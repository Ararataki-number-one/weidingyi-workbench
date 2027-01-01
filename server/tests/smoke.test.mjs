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

test('Native polling excludes private previews and interactive titles exclude message bodies', () =>
  withHub(async ({ root, request, json }) => {
    const home = join(root, '..', 'codex');
    const id = 'cx-widget';
    const timestamp = '2026-01-02T12:00:00Z';
    await mkdir(join(home, 'sessions'));
    await writeFile(join(home, 'session_index.jsonl'), jsonLines([{ id, thread_name: 'Test title', updated_at: timestamp }]));
    await writeFile(join(home, 'sessions', 'rollout-widget.jsonl'), jsonLines([
      { timestamp, type: 'session_meta', payload: { id, cwd: root, timestamp } },
      { timestamp, type: 'event_msg', payload: { type: 'agent_message', message: 'private message' } },
    ]));
    await json('productivity/clipboard', 'POST', { text: 'private clipboard', source: 'web', push: false });
    const full = await json('ai/sessions?limit=3');
    assert.equal(full.sessions[0].preview, 'private message');
    const { provider, title, status, updatedAt } = full.sessions[0];
    assert.equal(title, 'Test title');
    assert.deepEqual(await json('ai/sessions?limit=3&compact=1'),
      { sessions: [{ id, provider, title, status, updatedAt }] });
    for (const path of ['widgets/overview', 'island/summary?compact=1']) {
      assert.equal((await request(path, { remote: true })).status, 401);
      const data = await json(path);
      const expected = {
        ai: ['active', 'antigravity', 'codex', 'runningJobs'], cpu: ['percent'],
        memory: ['percent'], network: ['rxBps', 'txBps'],
      };
      if (path === 'widgets/overview') expected.tunnel = ['ready', 'running'];
      assert.deepEqual(Object.keys(data).sort(), Object.keys(expected));
      for (const [key, fields] of Object.entries(expected)) {
        assert.deepEqual(Object.keys(data[key]).sort(), fields);
        for (const value of Object.values(data[key]))
          assert.ok(key === 'tunnel' ? typeof value === 'boolean' : Number.isFinite(value));
      }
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

import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { createRemoteAdapter } from '../adapters/remote.mjs';

const jpeg = Buffer.from([255, 216, 255, 217]);
function desktopFixture() {
  const requests = [];
  const live = new Set();
  let busy = 0, peak = 0, starts = 0;
  function mockWorker() {
    starts++;
    const child = new EventEmitter();
    live.add(child);
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.kill = () => {
      if (live.delete(child)) child.emit('exit', 1);
    };
    child.stdin.on('data', bytes => {
      const request = JSON.parse(bytes);
      requests.push(request);
      peak = Math.max(peak, ++busy);
      setImmediate(() => {
        busy--;
        if (request.text === 'crash') return child.kill();
        const id = request.text === 'mismatch' ? -1 : request.id;
        const reply = JSON.stringify({ id, ok: true, b64: jpeg.toString('base64') });
        child.stdout.write(reply.slice(0, 5));
        child.stdout.write(reply.slice(5) + '\r\n');
      });
    });
    return child;
  }
  return { mockWorker, requests, live, get starts() { return starts; }, get peak() { return peak; } };
}

async function testGateway(t, options) {
  const dir = await mkdtemp(join(tmpdir(), 'hub-v2-'));
  const cli = join(dir, 'simulated.mjs');
  await writeFile(cli, `
    import { spawn } from 'node:child_process';
    const sub = spawn(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], { stdio: 'inherit' });
    sub.once('spawn', () => console.log(process.pid));
    setTimeout(()=>{},30000);
  `);
  const server = createServer({ dataDir: dir, background: false, codexHome: dir,
    antigravityHome: dir, codexExecutable: cli, ...options });
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const request = (path, body, headers) => fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST', body: JSON.stringify(body),
    headers: { Connection: 'close', ...headers }, signal: AbortSignal.timeout(8000),
  });
  return { server, request };
}

test('Remote input validates relative pixels, drag endpoints and shortcut names', async t => {
  const desktop = desktopFixture();
  const { request } = await testGateway(t, desktop);
  const move = { type: 'move_rel', dx: -10, dy: 23 };
  const drag = { type: 'drag', x: 0, y: 0.5, x2: 1, y2: 0 };
  for (const body of [move, drag, { type: 'key', key: 'Win+D' }])
    assert.deepEqual(await (await request('remote/input', body)).json(), { ok: true });
  for (const body of [{ ...move, dy: 4097 }, { ...move, dx: '1' }, { ...move, dx: 1.5 },
    { ...drag, x2: -0.01 }, { ...drag, y: null }, { ...drag, y2: undefined },
    { type: 'key', key: 'constructor' }, { type: 'unknown' }])
    assert.equal((await request('remote/input', body)).status, 400);
  assert.deepEqual(desktop.requests.map(r => r.type), ['move_rel', 'drag', 'key']);
  assert.equal(desktop.requests[2].mod1, 0x5b);
});

test('Desktop JSON lines serialize requests, match IDs, clamp options and recover after exit', async t => {
  const d = desktopFixture();
  const remote = createRemoteAdapter(d);
  t.after(() => remote.close());
  assert.equal(d.starts, 0);
  const [image] = await Promise.all([remote.captureScreenshot({ quality: 120, maxWidth: 100 }),
    remote.sendInput({ type: 'text', text: '换行\n🙂' }), remote.captureScreenshot({ quality: 1 })]);
  assert.deepEqual(image, jpeg);
  assert.equal(d.peak, 1);
  assert.equal(d.starts, 1);
  assert.deepEqual(d.requests.map(r => r.id), [1, 2, 3]);
  assert.deepEqual(d.requests[0], { id: 1, op: 'screenshot', quality: 90, maxWidth: 480 });
  assert.equal(d.requests[2].quality, 30);
  for (const text of ['crash', 'mismatch']) {
    await assert.rejects(remote.sendInput({ type: 'text', text }), { statusCode: 503 });
    await remote.sendInput({ type: 'click' });
  }
  assert.equal(d.starts, 3);
  assert.equal(d.requests.length, 7);
  remote.close();
  assert.equal(d.live.size, 0);
  await assert.rejects(remote.captureScreenshot(), { statusCode: 503 });
});

test('Screenshot cache varies by options and expires, idle worker restarts lazily', async t => {
  const d = desktopFixture();
  const remote = createRemoteAdapter({ mockWorker: d.mockWorker, idleMs: 40 });
  t.after(() => remote.close());
  await Promise.all([remote.captureScreenshot(), remote.captureScreenshot()]);
  await remote.captureScreenshot();
  assert.equal(d.requests.length, 1);
  await remote.captureScreenshot({ quality: 70 });
  assert.equal(d.requests.length, 2);
  await delay(110);
  assert.equal(d.live.size, 0);
  await remote.captureScreenshot({ quality: 70 });
  assert.equal(d.starts, 2);
});

test('Authenticated MJPEG sends two complete parts and stops capturing on disconnect', async t => {
  const d = desktopFixture();
  const { request, server } = await testGateway(t, d);
  const headers = { 'CF-Connecting-IP': '192.0.2.7' };
  assert.equal((await request('remote/stream', undefined, headers)).status, 401);
  assert.equal(d.starts, 0);
  headers.Authorization = 'Bearer ' + (await (await request('auth/pairing')).json()).token;
  const still = await request('remote/screenshot?maxWidth=800&quality=70', undefined, headers);
  assert.deepEqual(Buffer.from(await still.arrayBuffer()), jpeg);
  assert.deepEqual(d.requests[0], { id: 1, op: 'screenshot', quality: 70, maxWidth: 800 });
  const response = await request('remote/stream?fps=99&quality=5&maxWidth=9999', undefined, headers);
  assert.equal(response.headers.get('content-type'), 'multipart/x-mixed-replace; boundary=frame');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-accel-buffering'), 'no');
  const part = Buffer.concat([Buffer.from('--frame\r\nContent-Type: image/jpeg\r\nContent-Length: 4\r\n\r\n'),
    jpeg, Buffer.from('\r\n')]);
  const reader = response.body.getReader();
  let data = Buffer.alloc(0);
  try {
    while (data.length < part.length * 2) {
      const chunk = await reader.read();
      assert.equal(chunk.done, false);
      data = Buffer.concat([data, chunk.value]);
    }
    assert.deepEqual(data.subarray(0, part.length * 2), Buffer.concat([part, part]));
    assert.equal(d.requests[1].maxWidth, 1920);
    assert.equal(d.requests[1].quality, 30);
  } finally { await reader.cancel(); }
  await delay(50);
  const count = d.requests.length;
  await delay(180);
  assert.equal(d.requests.length, count);
  assert.equal(await new Promise(resolve => server.getConnections((_, n) => resolve(n))), 0);
  await new Promise(resolve => server.close(resolve));
  assert.equal(d.live.size, 0);
});

test('Cancel Codex process tree, persist cancelled, publish SSE and handle repeat requests', async t => {
  const { request, server } = await testGateway(t);
  const reader = (await request('events')).body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  async function nextJob(predicate) {
    for (;;) {
      const split = pending.indexOf('\n\n');
      if (split < 0) {
        const { done, value } = await reader.read();
        assert.ok(!done);
        pending += value;
        continue;
      }
      const block = pending.slice(0, split);
      pending = pending.slice(split + 2);
      if (block.startsWith('event: ai_job_update\n')) {
        const job = JSON.parse(block.split('\ndata: ')[1]);
        if (predicate(job)) return job;
      }
    }
  }
  try {
    const { jobId } = await (await request('ai/send', { provider: 'codex', prompt: 'wait' })).json();
    const running = await nextJob(j => j.id === jobId && j.output);
    const pid = Number(running.output);
    assert.ok(pid > 0);
    const cancel = 'ai/jobs/' + jobId + '/cancel';
    assert.equal((await request(cancel, {}, { 'X-Forwarded-For': '192.0.2.4' })).status, 401);
    assert.equal((await request('ai/jobs/missing/cancel', {})).status, 404);
    assert.deepEqual(await (await request(cancel, {})).json(), { ok: true, status: 'cancelled' });
    const event = await nextJob(j => j.id === jobId && j.status !== 'running');
    assert.equal(event.status, 'cancelled');
    assert.deepEqual(server.hub.db.getJob(jobId), event);
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    assert.deepEqual(await (await request(cancel, {})).json(),
      { ok: true, status: 'cancelled', alreadyFinished: true });
  } finally { await reader.cancel(); }
});

test('Lost screenshot is retried once on a new worker', async t => {
  const d = desktopFixture();
  const remote = createRemoteAdapter({ mockWorker() {
    const child = d.mockWorker();
    if (d.starts === 1) child.stdin.once('data', child.kill);
    return child;
  } });
  t.after(() => remote.close());
  assert.deepEqual(await remote.captureScreenshot(), jpeg);
  assert.equal(d.starts, 2);
  assert.deepEqual(d.requests.map(r => r.id), [1, 2]);
});

if (process.platform !== 'win32') {
  test('Desktop routes report unsupported platform without affecting the gateway', async t => {
    const { request } = await testGateway(t);
    for (const path of ['remote/screenshot', 'remote/stream'])
      assert.equal((await request(path)).status, 501);
    assert.equal((await request('remote/input', { type: 'click' })).status, 501);
    assert.equal((await request('health')).status, 200);
  });
}
