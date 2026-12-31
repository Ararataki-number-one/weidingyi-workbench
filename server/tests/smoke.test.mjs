import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, appendFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDb } from '../db.mjs';
import { createCodexAdapter } from '../adapters/codex.mjs';
import { createAntigravityAdapter } from '../adapters/antigravity.mjs';
import { createHash } from 'node:crypto';
import { createServer as httpServer } from 'node:http';
import { symlink } from 'node:fs/promises';
import { createServer } from '../index.mjs';
import { createAuth, qrSvg } from '../auth.mjs';
import { createConfig } from '../config.mjs';
import { validateSidecarUrl } from '../adapters/remote.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'symhub-test-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}

const jsonLines = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';

test('Codex discovers nested rollouts, deduplicates events, filters boilerplate and refreshes FTS', async t => {
  const home = await fixture(t);
  const dir = join(home, 'sessions', '2025', '02', '03');
  await mkdir(dir, { recursive: true });
  const timestamp = '2025-02-03T05:00:00.000Z';
  const id = 'cx-example';
  const index = join(home, 'session_index.jsonl');
  const rollout = join(dir, 'rollout-2025-02-03-cx-example.jsonl');
  await writeFile(index, jsonLines([{ id, thread_name: '项目计划', updated_at: timestamp }]));
  const item = payload => ({ timestamp, type: 'response_item', payload });
  const event = payload => ({ timestamp, type: 'event_msg', payload });
  await writeFile(rollout, jsonLines([
    { timestamp, type: 'session_meta', payload: { id, session_id: id, cwd: home, cli_version: '1.2', timestamp } },
    { timestamp, type: 'turn_context', payload: { model: 'example', effort: 'high', approval_policy: 'on-request' } },
    event({ type: 'task_started' }),
    item({ type: 'message', role: 'developer', content: 'hiddenboilerplate' }),
    item({ type: 'message', role: 'user', content: '<environment_context>settings</environment_context>' }),
    item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Plan a journey' }] }),
    event({ type: 'user_message', message: 'Plan a journey' }),
    item({ type: 'custom_tool_call', name: 'lookup', input: 'map', call_id: 'a' }),
    item({ type: 'custom_tool_call_output', output: 'ready', call_id: 'a' }),
    item({ type: 'function_call', name: 'route', arguments: '{}' }),
    event({ type: 'agent_message', message: 'Found an itinerary' }),
    item({ type: 'message', role: 'assistant', content: 'Found an itinerary' }),
    event({ type: 'task_complete' }),
  ]) + '{"partial":');
  const db = createDb({ dataDir: home });
  const cx = createCodexAdapter({ codexHome: home, db });
  try {
    const [summary] = await cx.listSessions();
    assert.equal(summary.title, '项目计划');
    assert.equal(summary.messageCount, 2);
    assert.equal(summary.status, 'running');
    assert.equal(summary.createdAt, timestamp);
    assert.equal(summary.preview, 'Found an itinerary');
    assert.equal(summary.messages, undefined);
    const session = await cx.getSession(id);
    assert.deepEqual([session.cwd, session.model, session.effort, session.cliVersion], [home, 'example', 'high', '1.2']);
    assert.deepEqual(session.messages.map(m => m.role), ['event', 'user', 'tool', 'tool', 'tool', 'assistant', 'event']);
    assert.equal(session.messages[3].content, 'ready');
    assert.ok((await cx.getSession(id, { includeSystem: true })).messages.some(m => m.role === 'developer'));
    assert.equal(db.search('hiddenboilerplate').length, 0);
    assert.equal(db.search('journey')[0].provider, 'codex');
    await writeFile(index, '');
    await appendFile(rollout, '\n' + jsonLines([event({ type: 'agent_message', message: 'Revised route' })]));
    const [changed] = await cx.listSessions({ q: 'Revised' });
    assert.equal(changed.title, 'Plan a journey');
    assert.equal(changed.messageCount, 3);
    assert.equal(db.search('journey').length, 1);
    assert.equal(db.search('Revised')[0].id, id);
  } finally { cx.close(); db.close(); }
});

test('Codex passes literal argv and streams job output, stderr and exit status', { timeout: 20000 }, async t => {
  const home = await fixture(t);
  const cli = join(home, 'fake CLI.mjs');
  await writeFile(cli, [
    'const args = process.argv.slice(2);',
    'if (args.includes("--version")) console.log("codex-fixture 1.0");',
    'else if (args.includes("--help")) console.log("queue <session> <text> --resume");',
    'else { console.log(JSON.stringify(args)); console.error("diagnostic"); }',
  ].join('\n'));
  const db = createDb({ dataDir: home });
  const events = [];
  let done;
  const cx = createCodexAdapter({
    codexHome: home, codexExecutable: cli, db,
    emit(type, job) {
      events.push({ type, job });
      if (job.status !== 'running') done.resolve(job);
    },
  });
  try {
    assert.match((await cx.smokeTest()).detail, /codex-fixture/);
    const prompt = '查找 "雪" & echo $HOME | %PATH%';
    const sessionId = 'cx-example';
    for (const [input, argv] of [
      [{ sessionId }, ['queue', sessionId, prompt, '--resume']],
      [{ sessionId, mode: 'exec' }, ['exec', 'resume', sessionId, prompt]],
      [{}, ['exec', '-C', home, '--skip-git-repo-check', prompt]],
    ]) {
      done = Promise.withResolvers();
      const { jobId } = await cx.sendMessage({ ...input, prompt, cwd: home });
      const finished = await done.promise;
      assert.deepEqual(finished, db.getJob(jobId));
      assert.equal(finished.status, 'completed');
      assert.equal(finished.exitCode, 0);
      assert.deepEqual(JSON.parse(finished.output), argv);
      assert.match(finished.error, /diagnostic/);
      assert.ok(events.some(e => e.type === 'ai_job_update' && e.job.id === jobId && e.job.status === 'running' && e.job.output));
    }
    await assert.rejects(cx.sendMessage({ sessionId: '--profile', prompt }), { statusCode: 400 });
  } finally { cx.close(); db.close(); }
});

test('Antigravity local messages, read-only titles, token totals and Connect JSON with offline fallback', async t => {
  const home = await fixture(t);
  const dir = join(home, 'brain', 'ag-example', '.system_generated', 'logs');
  await mkdir(dir, { recursive: true });
  const created_at = '2025-03-04T01:02:03Z';
  await writeFile(join(dir, 'transcript.jsonl'), jsonLines([
    { type: 'USER_INPUT', step_index: 0, created_at, content: '<USER_REQUEST>整理日志</USER_REQUEST><ADDITIONAL_METADATA>private</ADDITIONAL_METADATA>' },
    { type: 'PLANNER_RESPONSE', created_at, model: 'stage-1', thinking: 'check', tool_calls: [{ name: 'list' }], input_tokens: 7, output_tokens: 2 },
    { type: 'PLANNER_RESPONSE', created_at, model: 'stage-2', content: 'Complete', input_tokens: 12, output_tokens: 5, cache_read_tokens: 3 },
    { type: 'ERROR_MESSAGE', created_at, error: 'retry', error_code: 4 },
  ]));
  const db = createDb({ dataDir: home });
  const config = { antigravity: { lsAddress: '127.0.0.1:12345', csrfToken: 'test-only' } };
  const calls = [];
  let offline = true;
  const ag = createAntigravityAdapter({
    antigravityHome: home, db, config,
    async fetchImpl(url, options) {
      if (offline) throw new Error('Unavailable test-only');
      calls.push({ url, ...options, body: JSON.parse(options.body) });
      if (url.endsWith('/CreateConversation')) return Response.json({ conversationId: 'created' });
      if (url.endsWith('/UpdateConversation')) return Response.json({});
      return Response.json({ conversations: [{
        conversationId: 'ag-example', title: 'Live title', pinned: true, starred: true, tags: ['test'], runState: 'RUN_STATE_RUNNING',
      }] });
    },
  });
  try {
    const [local] = await ag.listSessions();
    assert.equal(local.title, '整理日志');
    assert.equal(local.messageCount, 4);
    assert.equal(local.model, 'stage-2');
    assert.deepEqual(local.tokens, { input: 19, output: 7, cacheRead: 3 });
    assert.equal(db.search('整理日志')[0].provider, 'antigravity');
    assert.equal(ag.connectionStatus().connected, false);
    assert.doesNotMatch(ag.connectionStatus().message, /test-only/);
    const summaries = new DatabaseSync(join(home, 'conversation_summaries.db'));
    try {
      summaries.exec("CREATE TABLE conversation_summaries(conversation_id TEXT, title TEXT); INSERT INTO conversation_summaries VALUES('ag-example','Saved title')");
    } finally { summaries.close(); }
    const detail = await ag.getSession(local.id);
    assert.equal(detail.title, 'Saved title');
    assert.deepEqual(detail.messages.map(m => m.role), ['user', 'assistant', 'assistant', 'error']);
    assert.equal(detail.messages[1].thinking, 'check');
    assert.equal(detail.messages[1].toolCalls[0].name, 'list');
    assert.equal(detail.messages[3].errorCode, 4);
    offline = false;
    const [live] = await ag.listSessions();
    assert.equal(live.title, 'Live title');
    assert.ok(live.pinned && live.starred && live.status === 'running');
    assert.deepEqual(live.tags, ['test']);
    const sent = await ag.sendMessage({ title: 'New', model: 'example', prompt: '你好', tags: ['new'] });
    assert.equal(sent.conversationId, 'created');
    assert.equal(db.getJob(sent.jobId).sessionId, 'created');
    await ag.updateConversation({ conversationId: 'created', annotations: { pinned: true } });
    assert.deepEqual(calls.map(c => c.url), ['ListConversations', 'CreateConversation', 'UpdateConversation'].map(
      name => 'http://127.0.0.1:12345/product.v1.ConversationService/' + name));
    assert.ok(calls.every(c => c.method === 'POST' && c.redirect === 'error' && c.headers['Connect-Protocol-Version'] === '1' &&
      c.headers['x-antigravity-csrf-token'] === 'test-only' && c.headers['Content-Type'] === 'application/json'));
    assert.deepEqual(calls[1].body, { title: 'New', model: 'example', prompt: [{ text: '你好' }], tags: ['new'] });
    assert.deepEqual(calls[2].body, { conversationId: 'created', annotations: { pinned: true } });
  } finally { ag.close(); db.close(); }
});

// Wave B. Each test owns its database, configuration, mock CLI and AI homes.
// Shutdown precedes fixture deletion, including on failed assertions (Windows).
async function withHub(run) {
  const dir = await mkdtemp(join(tmpdir(), 'symhub-http-'));
  const dataDir = join(dir, 'data');
  const root = join(dir, 'files');
  const codexHome = join(dir, 'codex');
  const antigravityHome = join(dir, 'ag');
  const codexExecutable = join(dir, 'cli.mjs');
  let server;
  async function close() {
    if (!server) return;
    await new Promise(resolve => server.close(resolve));
    server = null;
  }
  async function start() {
    server = createServer({
      dataDir, codexHome, antigravityHome, codexExecutable, background: false,
      fetchImpl: async () => { throw new Error('Offline fixture'); },
    });
    // Keep the test server bound to loopback; emulate the transport peer for
    // selected HTTP requests only. No production middleware or trust headers.
    server.prependListener('request', req => {
      if (req.headers['x-test-peer'] === 'remote') {
        Object.defineProperty(req.socket, 'remoteAddress', { value: '192.0.2.18', configurable: true });
      }
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
  }
  function request(path, { method = 'GET', body, remote, headers } = {}) {
    return fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method, signal: AbortSignal.timeout(30000),
      headers: { Connection: 'close', ...(remote ? { 'x-test-peer': 'remote' } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: JSON.stringify(body),
    });
  }
  async function json(path, method = 'GET', body) {
    const response = await request(path, { method, body });
    const value = await response.json();
    assert.equal(response.status, 200, method + ' ' + path + ' ' + (value?.error || response.status));
    return value;
  }
  try {
    for (const folder of [dataDir, root, codexHome, antigravityHome]) await mkdir(folder);
    await writeFile(codexExecutable, 'console.log("codex-fixture 1.0 queue exec --resume");');
    await start();
    await run({ root, request, json, restart: async () => { await close(); await start(); } });
  } finally {
    await close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

test('Auth & QR: loopback, remote challenge, explicit bearer, login cookie and rotation', () =>
  withHub(async ({ request, json }) => {
    const health = await json('health');
    assert.equal(health.auth.local, true);
    assert.equal(health.auth.authenticated, true);
    const remote = { remote: true };
    assert.equal((await request('health', remote)).status, 401);
    assert.equal((await request('health', { headers: { 'CF-Connecting-IP': '198.51.100.7' } })).status, 401);
    assert.equal((await request('health', { headers: { 'X-Forwarded-For': '198.51.100.7' } })).status, 401);
    const pairing = await json('auth/pairing');
    const token = pairing.token || new URL(pairing.pairingUrl || pairing.url).searchParams.get('token');
    assert.ok(typeof token === 'string' && token.length > 0);
    const bearer = { ...remote, headers: { Authorization: 'Bearer ' + token } };
    const response = await request('health', bearer);
    assert.equal(response.status, 200);
    const authenticated = await response.json();
    assert.equal(authenticated.auth.local, false);
    assert.equal(authenticated.auth.authenticated, true);
    assert.equal((await request('auth/pairing', bearer)).status, 403);
    const svg = qrSvg('http://127.0.0.1:8080/?token=fixture');
    assert.match(svg, /<svg\b[^>]*\bxmlns=["']http:\/\/www\.w3\.org\/2000\/svg["'][^>]*>/);
    assert.match(svg, /<(?:path|rect)\b/);
    assert.match(svg, /<\/svg>\s*$/);
    const login = await request('auth/login', { ...remote, method: 'POST', body: { token } });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly/i);
    const session = { ...remote, headers: { Cookie: cookie.split(';')[0] } };
    assert.equal((await request('health', session)).status, 200);
    assert.equal((await request('remote/exec', { ...session, method: 'POST', body: {} })).status, 403);
    await json('auth/regenerate', 'POST', {});
    assert.equal((await request('health', bearer)).status, 401);
    assert.equal((await request('health', session)).status, 401);
  }));

test('DeskBox: map and browse a real folder, create and index a file, reject traversal, unmap', () =>
  withHub(async ({ root, request, json }) => {
    await mkdir(join(root, 'child'));
    await writeFile(join(root, 'starting.txt'), 'fixture');
    await json('deskbox/boxes', 'POST', { name: 'WaveB', path: root });
    const { boxes } = await json('deskbox/boxes');
    const box = boxes.find(b => b.name === 'WaveB');
    assert.ok(box?.id);
    const path = 'deskbox/boxes/' + encodeURIComponent(box.id);
    const { files } = await json(path + '/files');
    assert.ok(files.some(f => f.name === 'starting.txt' && f.relPath === f.name));
    assert.ok(files.some(f => f.name === 'child'));
    const file = { boxId: box.id, subpath: 'child', name: 'wavefixture.txt', content: '文件内容 ✓' };
    await json('deskbox/new-file', 'POST', file);
    assert.equal(await readFile(join(root, 'child', file.name), 'utf8'), file.content);
    const entries = await json(path + '/files?subpath=child');
    assert.ok(entries.files.some(f => f.name === file.name));
    const search = await json('search?q=wavefixture');
    assert.ok(search.results.some(f => f.provider === 'deskbox' && f.id.endsWith(file.name)));
    for (const subpath of ['../', '../data']) {
      const listing = await request(path + '/files?subpath=' + encodeURIComponent(subpath));
      assert.ok([400, 403].includes(listing.status), 'Unexpected list status ' + listing.status);
      const creation = await request('deskbox/new-file', { method: 'POST', body: { ...file, subpath } });
      assert.ok([400, 403].includes(creation.status), 'Unexpected create status ' + creation.status);
    }
    await assert.rejects(readFile(join(root, '..', file.name)), { code: 'ENOENT' });
    await json(path, 'DELETE');
    assert.ok(!(await json('deskbox/boxes')).boxes.some(b => b.id === box.id));
    assert.equal(await readFile(join(root, 'starting.txt'), 'utf8'), 'fixture');
  }));

test('Productivity: persisted CRUD, Chinese FTS5, punctuation, updates and removal from search', () =>
  withHub(async ({ json }) => {
    const base = 'productivity/';
    const search = async q => (await json('search?q=' + encodeURIComponent(q))).results;
    const todo = await json(base + 'todos', 'POST', { text: '整理项目', title: '整理项目' });
    const note = await json(base + 'notes', 'POST', { title: '研究笔记', content: '初稿 alphaone', body: '初稿 alphaone' });
    const clip = await json(base + 'clipboard', 'POST', { text: '原文', source: 'web', push: false });
    const records = { todos: todo, notes: note, clipboard: clip };
    const path = key => base + key + '/' + encodeURIComponent(records[key].id);
    const before = await json(base + 'state');
    for (const [key, record] of Object.entries(records)) {
      assert.ok(record.id != null && before[key].some(row => row.id === record.id));
    }
    assert.ok((await search('研究笔记')).some(r => r.id === note.id));
    assert.ok((await search('整理项目')).some(r => r.id === todo.id));
    assert.ok((await search('alphaone')).some(r => r.id === note.id));
    for (const q of ['中文 + C++', '" OR ( *', '[]{}:/\\', '计划 - "雪" & %', '📝']) {
      assert.ok(Array.isArray(await search(q)));
    }
    await json(path('todos'), 'PATCH', { done: true, completed: true });
    await json(path('notes'), 'PATCH', { content: '更新 betatwo', body: '更新 betatwo', pinned: true });
    await json(path('clipboard'), 'PATCH', { text: '已编辑', source: 'web' });
    const after = await json(base + 'state');
    const updated = after.todos.find(t => t.id === todo.id);
    assert.ok(updated.done ?? updated.completed);
    const edited = after.notes.find(n => n.id === note.id);
    assert.ok(edited.pinned);
    assert.equal(edited.content ?? edited.body, '更新 betatwo');
    const { items } = await json(base + 'clipboard');
    assert.ok(items.some(c => c.id === clip.id && c.text === '已编辑'));
    assert.ok(!(await search('alphaone')).some(r => r.id === note.id));
    assert.ok((await search('betatwo')).some(r => r.id === note.id));
    for (const key of Object.keys(records)) await json(path(key), 'DELETE');
    const end = await json(base + 'state');
    for (const [key, record] of Object.entries(records)) assert.ok(!end[key].some(r => r.id === record.id));
    assert.ok(!(await search('betatwo')).some(r => r.id === note.id));
    assert.ok(!(await search('整理项目')).some(r => r.id === todo.id));
  }));

function checkMetrics({ cpu, memory, network }) {
  for (const value of [cpu.percent, memory.percent]) assert.ok(Number.isFinite(value) && value >= 0 && value <= 100);
  for (const value of [network.rxBps, network.txBps]) assert.ok(Number.isFinite(value) && value >= 0);
}
function checkIsland(summary) {
  checkMetrics(summary);
  const { ai, clipboard } = summary;
  for (const value of [ai.active, ai.codex, ai.antigravity, ai.runningJobs, clipboard.count]) {
    assert.ok(Number.isInteger(value) && value >= 0);
  }
  assert.equal(ai.active, ai.codex + ai.antigravity);
  assert.equal(typeof ai.preview, 'string');
  assert.equal(typeof clipboard.preview, 'string');
}

test('Desktop and island: desktop persists across a restart and summaries reflect SQLite data', () =>
  withHub(async ({ json, restart }) => {
    const desktop = { theme: 'warmStudio', detached: { net: { x: 104, y: 208 }, timer: { x: 320, y: 86 } } };
    const initial = await json('state/desktop');
    assert.ok(initial === null || typeof initial === 'object');
    assert.deepEqual(await json('state/desktop', 'PUT', desktop), desktop);
    assert.deepEqual(await json('state/desktop'), desktop);
    await json('productivity/clipboard', 'POST', { text: '跨端同步', source: 'web', push: false });
    await restart();
    assert.deepEqual(await json('state/desktop'), desktop);
    const summary = await json('island/summary');
    checkIsland(summary);
    assert.equal(summary.clipboard.count, 1);
    assert.match(summary.clipboard.preview, /跨端同步/);
    const overview = await json('overview');
    checkIsland(overview);
    for (const key of ['deskboxCount', 'todos', 'notes', 'upstreamUpdates', 'antigravity']) {
      assert.ok(Object.hasOwn(overview, key));
    }
  }));

test('Upstream radar, seven adapter contracts and system telemetry without a GitHub refresh', () =>
  withHub(async ({ json }) => {
    const { projects } = await json('upstream/status');
    assert.ok(Array.isArray(projects) && projects.length > 0);
    for (const project of projects) assert.ok(project.id || project.name);
    const { ok, ranAt, results } = await json('upstream/smoke-test', 'POST', {});
    assert.equal(typeof ok, 'boolean');
    assert.ok(ranAt);
    assert.equal(results.length, 7);
    assert.deepEqual(results.map(r => r.id).sort(), [
      'antigravity_adapter', 'auth_qr', 'codex_adapter', 'db_fts5', 'deskbox_adapter', 'remote_adapter', 'system_adapter',
    ]);
    for (const result of results) {
      assert.equal(typeof result.passed, 'boolean');
      assert.ok(result.name && result.status);
      assert.equal(typeof result.detail, 'string');
      assert.ok(Number.isFinite(result.durationMs) && result.durationMs >= 0);
    }
    const metrics = await json('system/metrics');
    checkMetrics(metrics);
    assert.ok(['native', 'glances'].includes(metrics.source));
    assert.ok(Array.isArray(metrics.disks));
    assert.ok(Array.isArray(metrics.topProcesses));
  }));

test('SSE: initial metrics, island and persisted desktop change are delivered on one connection', () =>
  withHub(async ({ request, json }) => {
    const response = await request('events');
    assert.match(response.headers.get('content-type'), /^text\/event-stream/);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    async function next(name) {
      for (;;) {
        const boundary = buffer.indexOf('\n\n');
        if (boundary === -1) {
          const chunk = await reader.read();
          assert.equal(chunk.done, false);
          buffer += chunk.value;
          continue;
        }
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (block.startsWith('event: ' + name + '\n')) return JSON.parse(block.split('\ndata: ')[1]);
      }
    }
    try {
      checkMetrics(await next('metrics'));
      checkIsland(await next('island_update'));
      const value = { theme: 'obsidianDark', detached: {} };
      await json('state/desktop', 'PUT', value);
      assert.deepEqual(await next('state_update'), { key: 'desktop', value });
    } finally { await reader.cancel(); }
  }));
