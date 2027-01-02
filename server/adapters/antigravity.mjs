import { execFile, spawn } from 'node:child_process';
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const provider = 'antigravity';
const setup = '本地会话记录可直接浏览；安装并登录官方 agy CLI 即可零配置实时发消息，或在「机房与设置」配置本机 Antigravity 服务地址与 CSRF Token。';
const unavailable = 'Antigravity 服务暂时不可用。' + setup;
const badRequest = message => Object.assign(new Error(message), { statusCode: 400 });
const asText = value => typeof value === 'string' ? value.trim() : '';
const snippet = (value, length) => value.replace(/\s+/g, ' ').trim().slice(0, length);
const zeroTokens = () => ({ input: 0, output: 0, cacheRead: 0 });
const iso = ms => new Date(ms).toISOString();

const defaultModels = [
  { id: '', label: 'Antigravity 默认模型' },
  { id: 'gemini-helium-low', label: 'Gemini Helium (Low)' },
  { id: 'gemini-helium-medium', label: 'Gemini Helium (Medium)' },
  { id: 'gemini-helium-high', label: 'Gemini Helium (High)' },
  { id: 'gemini-4-neon-high', label: 'Gemini Neon (High)' },
  { id: 'gemini-4-neon-xhigh', label: 'Gemini Neon (XHigh)' },
  { id: 'gemini-4-carbon-high', label: 'Gemini Carbon (High)' },
  { id: 'gemini-4-hydrogen-high', label: 'Gemini Hydrogen (High)' },
  { id: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 (Medium)' },
  { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
];

// Never invoke a .cmd/.ps1 shim with untrusted arguments.
async function findAgyCli(executable) {
  if (executable === false) return null;
  const candidates = [];
  if (executable) candidates.push(executable);
  else {
    const paths = (process.env.PATH || '').split(delimiter).map(dir => dir.replace(/^"|"$/g, ''));
    if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
      paths.push(join(process.env.LOCALAPPDATA, 'agy', 'bin'));
    }
    for (const dir of paths.filter(isAbsolute)) {
      if (process.platform === 'win32') candidates.push(join(dir, 'agy.exe'));
      else candidates.push(join(dir, 'agy'));
    }
  }
  for (const path of candidates) {
    if (!isAbsolute(path) || !(await stat(path).catch(() => null))?.isFile()) continue;
    if (/\.[cm]?js$/i.test(path)) return { command: process.execPath, args: [path] };
    if (process.platform !== 'win32' || /\.exe$/i.test(path)) return { command: path, args: [] };
  }
  return null;
}

function probeCli(cli, args, timeout = 5000) {
  return new Promise(resolve => {
    if (!cli) return resolve('');
    execFile(cli.command, [...cli.args, ...args], { windowsHide: true, timeout, maxBuffer: 256 * 1024 },
      (error, out) => resolve(error ? '' : out.trim()));
  });
}

async function killTree(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return false;
  if (process.platform === 'win32') {
    const exe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    return new Promise((resolve, reject) => {
      execFile(exe, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 },
        error => error ? reject(error) : resolve(true));
    });
  }
  process.kill(-child.pid, 'SIGKILL');
  return true;
}

function cleanInput(value) {
  const content = asText(value);
  // UI metadata appended after USER_REQUEST includes editor state, not the prompt.
  return content.match(/<USER_REQUEST>([\s\S]*?)(?:<\/USER_REQUEST>|<ADDITIONAL_METADATA>|$)/i)?.[1].trim() ?? content;
}

function readTitles(path) {
  let database;
  try {
    database = new DatabaseSync(path, { readOnly: true });
    const columns = database.prepare('PRAGMA table_info(conversation_summaries)').all();
    const id = columns.some(c => c.name === 'conversation_id') ? 'conversation_id' : 'id';
    const rows = database.prepare('SELECT ' + id + ' AS id, title FROM conversation_summaries').all();
    return new Map(rows.map(r => [r.id, asText(r.title)]));
  } catch {
    // An absent, locked or migrated summary store must never block local browsing.
    return null;
  } finally {
    database?.close();
  }
}

async function parseTranscript(file, full = false) {
  const session = {
    id: file.id, provider, title: '', model: '', messageCount: 0, preview: '', tokens: zeroTokens(),
    source: file.source || 'app',
  };
  const messages = [];
  const body = [];
  let created = 0, updated = 0;
  const handle = await open(file.path, 'r');
  try {
    for await (const line of handle.readLines({ encoding: 'utf8' })) {
      let row;
      try { row = JSON.parse(line.replace(/^\uFEFF/, '')); } catch { continue; }
      if (!row) continue;
      const time = Date.parse(row.created_at);
      if (time) {
        created ||= time;
        updated = Math.max(updated, time);
      }
      let role, content;
      if (row.type === 'USER_INPUT') {
        role = 'user';
        content = cleanInput(row.content);
        session.title ||= snippet(content, 96);
      } else if (row.type === 'PLANNER_RESPONSE') {
        role = 'assistant';
        content = asText(row.content);
        session.model = asText(row.model) || session.model;
      } else if (row.type === 'ERROR_MESSAGE') {
        role = 'error';
        content = asText(row.error) || asText(row.error?.message) || asText(row.content) || String(row.error_code ?? 'Error');
      } else continue;

      const tokens = {
        input: Number(row.input_tokens) || 0,
        output: Number(row.output_tokens) || 0,
        cacheRead: Number(row.cache_read_tokens) || 0,
      };
      for (const key of Object.keys(tokens)) session.tokens[key] += tokens[key];
      session.messageCount++;
      if (content) session.preview = snippet(content, 240);
      if (full) {
        messages.push({
          role, content, tokens, model: asText(row.model), thinking: asText(row.thinking),
          toolCalls: Array.isArray(row.tool_calls) ? row.tool_calls : [],
          createdAt: row.created_at, stepIndex: row.step_index, errorCode: row.error_code,
        });
      } else if (content) body.push(content);
    }
  } finally {
    await handle.close();
  }
  session.createdAt = iso(created || file.birthtimeMs || file.mtimeMs);
  session.updatedAt = iso(updated || file.mtimeMs);
  if (full) session.messages = messages;
  return { session, body: body.join('\n') };
}

function merge(session, title, live, mtimeMs, running) {
  const annotations = live?.annotations ?? {};
  const runState = live?.runState ?? live?.status?.runState;
  const active = runState === 'RUN_STATE_RUNNING' || running?.has(session.id) ||
    Date.now() - Math.max(mtimeMs, Date.parse(session.updatedAt) || 0) < 120_000;
  return {
    ...session,
    title: asText(live?.title) || asText(annotations.title) || title || session.title || session.id,
    runState, pinned: Boolean(live?.pinned ?? annotations.pinned),
    starred: Boolean(live?.starred ?? annotations.starred), tags: live?.tags ?? annotations.tags ?? [],
    status: active ? 'running' : 'idle',
  };
}

function liveSummary(id, live) {
  return {
    id, provider, title: '', model: asText(live.model), preview: asText(live.preview),
    createdAt: asText(live.createdAt ?? live.createTime),
    updatedAt: asText(live.updatedAt ?? live.updateTime ?? live.lastModifiedTime),
    messageCount: 0, tokens: zeroTokens(),
  };
}

export function createAntigravityAdapter({
  antigravityHome, antigravityCliHome, agyExecutable, config = {}, db, emit = () => {},
  fetchImpl = globalThis.fetch,
} = {}) {
  const explicitHome = antigravityHome != null;
  const home = resolve(antigravityHome ?? join(homedir(), '.gemini', 'antigravity'));
  const cliHome = antigravityCliHome
    ? resolve(antigravityCliHome)
    : explicitHome
      ? null
      : resolve(join(homedir(), '.gemini', 'antigravity-cli'));
  const allowHostCli = agyExecutable !== undefined ? agyExecutable : (explicitHome && !antigravityCliHome ? false : undefined);
  const homes = [
    { dir: home, brain: join(home, 'brain'), source: 'app' },
    ...(cliHome && cliHome !== home ? [{ dir: cliHome, brain: join(cliHome, 'brain'), source: 'cli' }] : []),
  ];
  const cache = new Map();
  const pending = new Map();
  const controller = new AbortController();
  const sending = new Map();
  const children = new Map();
  let closed = false;
  let connection = { connected: false, message: '尚未检查 Antigravity 连接。' };
  let cliInfo = null;
  let cliProbing = null;
  let modelsCache = null;
  let modelsAt = 0;
  const titleStores = new Map();

  async function ensureCli() {
    if (allowHostCli === false) return null;
    if (cliInfo && cliInfo.checkedAt && Date.now() - cliInfo.checkedAt < 60_000) return cliInfo;
    cliProbing ??= (async () => {
      const cli = await findAgyCli(allowHostCli);
      const version = cli ? await probeCli(cli, ['--version'], 4000) : '';
      cliInfo = { cli, version, checkedAt: Date.now() };
      return cliInfo;
    })().finally(() => { cliProbing = null; });
    return cliProbing;
  }
  if (allowHostCli !== false) ensureCli().catch(() => {});

  // Opening the optional database is synchronous. Re-read it only when its
  // main file or WAL changes, and retry on the next request after a lock.
  async function getTitles() {
    const merged = new Map();
    for (const root of homes) {
      const path = join(root.dir, 'conversation_summaries.db');
      const [main, wal] = await Promise.all([path, path + '-wal'].map(file => stat(file).catch(() => null)));
      if (!main) continue;
      const version = [main.mtimeMs, main.size, wal?.mtimeMs, wal?.size].join(':');
      const prior = titleStores.get(path);
      let map = prior?.version === version ? prior.map : null;
      if (!map) {
        map = readTitles(path);
        if (map) titleStores.set(path, { version, map });
      }
      if (map) for (const [k, v] of map) if (v && !merged.has(k)) merged.set(k, v);
    }
    return merged;
  }

  function credentials() {
    const cfgAddr = config.antigravity?.lsAddress;
    const cfgToken = config.antigravity?.csrfToken;
    if (cfgAddr && cfgToken) return { address: cfgAddr, token: cfgToken };
    if (agyExecutable !== undefined) return null;
    const address = process.env.ANTIGRAVITY_LS_ADDRESS;
    const token = process.env.ANTIGRAVITY_CSRF_TOKEN;
    return address && token ? { address, token } : null;
  }
  function connectionStatus() {
    if (credentials()) return { configured: true, mode: 'connect', ...connection };
    if (cliInfo?.cli) {
      return {
        configured: true,
        connected: true,
        mode: 'cli',
        cliVersion: cliInfo.version || '',
        message: '已连接本机 Antigravity CLI' + (cliInfo.version ? ' (agy ' + cliInfo.version + ')' : ' (agy)'),
      };
    }
    return { configured: false, connected: false, mode: 'none', message: setup };
  }

  async function listModels() {
    if (modelsCache && Date.now() - modelsAt < 600_000) return modelsCache;
    const info = await ensureCli();
    if (!info?.cli) return defaultModels;
    const raw = await probeCli(info.cli, ['models'], 10_000);
    const parsed = [];
    for (const line of raw.split(/\r?\n/)) {
      const m = /^([a-z0-9][a-z0-9._:-]{1,96})\t+(.+)$/i.exec(line.trim());
      if (m) parsed.push({ id: m[1], label: m[2].trim() });
    }
    if (parsed.length) {
      modelsCache = [{ id: '', label: 'Antigravity 默认模型' }, ...parsed];
      modelsAt = Date.now();
      return modelsCache;
    }
    return defaultModels;
  }

  async function request(method, payload, signal = controller.signal) {
    const options = credentials();
    if (!options) throw Object.assign(new Error(setup), { statusCode: 503 });
    try {
      const { address, token } = options;
      const url = new URL(/^https?:\/\//i.test(address) ? address : 'http://' + address);
      if (!['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
          url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error();
      url.pathname = '/product.v1.ConversationService/' + method;
      const response = await fetchImpl(url.href, {
        method: 'POST', redirect: 'error',
        headers: {
          'Content-Type': 'application/json', 'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': token,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.any([controller.signal, signal, AbortSignal.timeout(method === 'ListConversations' ? 2500 : 15000)]),
      });
      if (!response.ok) throw new Error();
      const data = await response.json();
      signal.throwIfAborted();
      connection = { connected: true, message: '已连接 Antigravity 服务。' };
      return data;
    } catch {
      // Do not echo server bodies, request headers or credential-bearing errors.
      signal.throwIfAborted();
      connection = { connected: false, message: unavailable };
      throw Object.assign(new Error(unavailable), { statusCode: 503 });
    }
  }

  async function listLiveConversations() {
    if (!credentials()) return [];
    try {
      const data = await request('ListConversations', {});
      const conversations = data.conversations ?? data.conversationSummaries ?? data.summaries ?? [];
      return Array.isArray(conversations) ? conversations :
        Object.entries(conversations).map(([id, item]) => ({ id, ...item }));
    } catch { return []; }
  }

  async function liveById() {
    const byId = new Map();
    for (const item of await listLiveConversations()) {
      const id = item?.conversationId || item?.id;
      if (typeof id === 'string' && id) byId.set(id, item);
    }
    return byId;
  }

  function createConversation({ title, model, prompt, tags }, signal) {
    if (!asText(prompt)) throw badRequest('A text prompt is required.');
    return request('CreateConversation', { title, model, prompt: [{ text: prompt }], tags }, signal);
  }

  function updateConversation({ conversationId, annotations }) {
    if (!asText(conversationId) || !annotations || typeof annotations !== 'object' || Array.isArray(annotations)) {
      throw badRequest('Provide a conversation id and annotations.');
    }
    return request('UpdateConversation', { conversationId, annotations });
  }

  async function discover(onlyId) {
    const byId = new Map();
    for (const root of homes) {
      const entries = await readdir(root.brain, { withFileTypes: true }).catch(() => []);
      const files = await Promise.all(entries.filter(e => e.isDirectory() && (!onlyId || onlyId === e.name)).map(async e => {
        const path = join(root.brain, e.name, '.system_generated', 'logs', 'transcript.jsonl');
        const st = await stat(path).catch(() => null);
        return st?.isFile() && {
          id: e.name, path, source: root.source, size: st.size, birthtimeMs: st.birthtimeMs, mtimeMs: st.mtimeMs,
        };
      }));
      for (const file of files.filter(Boolean)) {
        const prev = byId.get(file.id);
        if (!prev || file.mtimeMs > prev.mtimeMs) byId.set(file.id, file);
      }
    }
    return [...byId.values()].sort((a, b) => b.mtimeMs - a.mtimeMs);
  }

  async function summary(file, title, live) {
    const name = asText(live?.title) || asText(live?.annotations?.title) || title || '';
    const previous = cache.get(file.id);
    if (previous && previous.path === file.path && previous.mtimeMs === file.mtimeMs &&
        previous.size === file.size && previous.name === name) {
      return previous.session;
    }
    if (pending.has(file.id)) return pending.get(file.id);
    const reading = parseTranscript(file).catch(() => null).then(result => {
      if (!result || closed) return null;
      const { session, body } = result;
      db?.indexDocument({
        id: file.id, kind: 'session', provider, title: name || session.title || file.id, body, updatedAt: session.updatedAt,
      });
      cache.set(file.id, { path: file.path, size: file.size, mtimeMs: file.mtimeMs, session, name });
      return session;
    }).finally(() => pending.delete(file.id));
    pending.set(file.id, reading);
    return reading;
  }

  async function listSessions({ limit = 80, q = '', includeSubagents = false } = {}) {
    const [files, live, titles] = await Promise.all([discover(), liveById(), getTitles(), ensureCli()]);
    if (closed) return [];
    const ids = new Set(files.map(f => f.id));
    for (const id of cache.keys()) {
      if (!ids.has(id)) {
        cache.delete(id);
        db?.removeDocument({ id, kind: 'session', provider });
      }
    }
    const running = db?.runningSessionIds(provider);
    const sessions = [];
    const query = q.trim().toLowerCase();
    function add(session, mtimeMs) {
      if (!includeSubagents && /^\[UNDEF_MUSIC_BRAIN\]/.test(session.title || '')) return;
      const item = merge(session, titles.get(session.id), live.get(session.id), mtimeMs, running);
      if (!includeSubagents && /^\[UNDEF_MUSIC_BRAIN\]/.test(item.title || '')) return;
      if (!query || [item.title, item.preview, item.id].join('\n').toLowerCase().includes(query)) sessions.push(item);
    }
    for (const file of files) {
      if (closed || sessions.length >= limit) break;
      const session = await summary(file, titles.get(file.id), live.get(file.id));
      if (session) add(session, file.mtimeMs);
    }
    for (const [id, item] of live) if (!ids.has(id)) add(liveSummary(id, item), 0);
    return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
  }

  async function getSession(id) {
    const [[file], live, titles] = await Promise.all([discover(id), liveById(), getTitles()]);
    const item = live.get(id);
    const parsed = file && await parseTranscript(file, true).catch(() => null);
    if (closed || (!parsed && !item)) return null;
    const session = parsed?.session ?? { ...liveSummary(id, item), messages: [] };
    return merge(session, titles.get(id), item, file?.mtimeMs ?? 0, db?.runningSessionIds(provider));
  }

  async function buildCarryOverPrompt(conversationId, prompt, title) {
    let effectivePrompt = prompt;
    let effectiveTitle = title;
    if (conversationId) {
      const prev = await getSession(conversationId).catch(() => null);
      if (prev?.messages?.length) {
        const recent = prev.messages
          .filter(m => m.content && (m.role === 'user' || m.role === 'assistant'))
          .slice(-6)
          .map(m => `${m.role === 'user' ? '用户' : 'AI'}: ${snippet(m.content, 280)}`)
          .join('\n');
        if (recent) {
          effectivePrompt = `[续聊上下文 — 原会话「${prev.title || conversationId}」最近对话摘要]\n${recent}\n\n[用户本次新消息]\n${prompt}`;
          effectiveTitle ||= `续聊 · ${snippet(prev.title || conversationId, 48)}`;
        }
      }
    }
    return { effectivePrompt, effectiveTitle };
  }

  async function sendViaCli({ prompt, title, model, conversationId, sessionId, cwd, approvalMode }) {
    const info = await ensureCli();
    if (!info?.cli) return { jobId: null, status: 'not_configured', message: setup };
    const targetId = asText(conversationId || sessionId);
    if (targetId && !/^[\w][\w.-]{0,127}$/.test(targetId)) throw badRequest('Invalid Antigravity conversation id.');
    const safeModel = asText(model);
    if (safeModel && !/^[\w][\w.:-]{0,127}$/.test(safeModel)) throw badRequest('Invalid Antigravity model id.');
    let effectiveCwd = cwd || config.workspaceRoot || '';
    if (effectiveCwd) {
      if (typeof effectiveCwd !== 'string' || !isAbsolute(effectiveCwd) || /^[/\\]{2}/.test(effectiveCwd) ||
          !(await stat(effectiveCwd).catch(() => null))?.isDirectory()) {
        throw badRequest('Specify an existing local workspace directory.');
      }
    } else {
      effectiveCwd = homedir();
    }

    const canNativeResume = Boolean(
      targetId && cliHome &&
      (await stat(join(cliHome, 'brain', targetId, '.system_generated', 'logs', 'transcript.jsonl')).catch(() => null))?.isFile(),
    );
    const { effectivePrompt } = canNativeResume
      ? { effectivePrompt: prompt }
      : await buildCarryOverPrompt(targetId, prompt, title);

    const args = ['--output-format', 'stream-json', '--mode', approvalMode === 'safe' ? 'accept-edits' : 'auto'];
    if (safeModel) args.push('--model', safeModel);
    if (canNativeResume) args.push('--resume', targetId);
    args.push('-p=' + effectivePrompt);

    if (closed) throw Object.assign(new Error('Antigravity adapter closed.'), { statusCode: 503 });
    const job = db?.createJob({
      provider, sessionId: canNativeResume ? targetId : null, cwd: effectiveCwd, prompt, status: 'running',
    });
    if (job) emit('ai_job_update', job);

    const logs = { output: '', error: '' };
    let resolvedSessionId = canNativeResume ? targetId : '';
    let resultError = '';
    let stdoutBuf = '';
    let finished = false;
    let child;
    const done = Promise.withResolvers();
    const entry = { finish, done: done.promise };

    function pushUpdate(patch = {}) {
      if (!job || finished || closed) return;
      const update = { ...patch };
      if (resolvedSessionId) update.sessionId = resolvedSessionId;
      emit('ai_job_update', db.updateJob(job.id, update));
    }

    function parseLine(line) {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try { msg = JSON.parse(trimmed); } catch {
        logs.output = (logs.output + trimmed + '\n').slice(-1024 * 1024);
        pushUpdate({ output: logs.output });
        return;
      }
      const cid = msg.conversation_id || msg.step_update?.conversation_id || msg.result?.conversation_id;
      if (typeof cid === 'string' && cid && cid !== resolvedSessionId) {
        resolvedSessionId = cid;
        pushUpdate({ sessionId: cid });
      }
      if (msg.event === 'step_update' && msg.step_update) {
        const delta = msg.step_update.text_delta;
        if (typeof delta === 'string' && delta) {
          logs.output = (logs.output + delta).slice(-1024 * 1024);
          pushUpdate({ output: logs.output });
        }
      } else if (msg.event === 'result' && msg.result) {
        if (typeof msg.result.response === 'string' && msg.result.response && !logs.output.trim()) {
          logs.output = msg.result.response.slice(-1024 * 1024);
        }
        if (msg.result.status && msg.result.status !== 'SUCCESS') {
          resultError = asText(msg.result.error) || asText(msg.result.message) || String(msg.result.status);
        }
      }
    }

    function finish(code, error, forcedStatus) {
      if (finished || closed) return;
      finished = true;
      if (job) children.delete(job.id);
      if (stdoutBuf.trim()) parseLine(stdoutBuf);
      stdoutBuf = '';
      const extraError = [error, resultError].filter(Boolean).join('\n');
      if (extraError) logs.error = (logs.error ? logs.error + '\n' : '') + extraError;
      const status = forcedStatus || (code === 0 && !resultError ? 'completed' : 'failed');
      if (job) {
        emit('ai_job_update', db.updateJob(job.id, {
          output: logs.output,
          error: status === 'completed' ? '' : logs.error,
          exitCode: code,
          status,
          ...(resolvedSessionId ? { sessionId: resolvedSessionId } : {}),
        }));
      }
      done.resolve(status);
    }

    try {
      const env = { ...process.env };
      delete env.ANTIGRAVITY_CSRF_TOKEN;
      child = spawn(info.cli.command, [...info.cli.args, ...args], {
        shell: false, cwd: effectiveCwd, env, detached: process.platform !== 'win32',
        windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
      entry.child = child;
      if (job) children.set(job.id, entry);
      child.stdout.setEncoding('utf8').on('data', chunk => {
        if (finished || closed) return;
        stdoutBuf += chunk;
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop();
        for (const line of lines) parseLine(line);
      });
      child.stderr.setEncoding('utf8').on('data', chunk => {
        if (finished || closed) return;
        logs.error = (logs.error + chunk).slice(-256 * 1024);
      });
      child.once('error', err => finish(null, 'Antigravity CLI 启动失败: ' + err.code));
      child.once('close', async (code, signal) => {
        if (await entry.stopping) finish(code, null, 'cancelled');
        else finish(code, signal);
      });
    } catch (err) {
      finish(null, 'Antigravity CLI 启动失败: ' + err.code);
    }
    const message = canNativeResume
      ? '已通过 Antigravity CLI 原地继续当前会话。'
      : targetId
        ? '已携带原会话上下文通过 Antigravity CLI 开启可续聊会话。'
        : '已通过 Antigravity CLI 创建新会话。';
    return {
      jobId: job?.id ?? null,
      status: finished ? 'failed' : 'running',
      ...(resolvedSessionId ? { sessionId: resolvedSessionId, conversationId: resolvedSessionId } : {}),
      mode: 'cli',
      message,
    };
  }

  async function sendMessage({ prompt, title, model, tags, conversationId, sessionId, cwd, approvalMode }) {
    if (!asText(prompt) || prompt.includes('\0')) throw badRequest('A text prompt is required.');
    if (!credentials()) {
      return sendViaCli({ prompt, title, model, conversationId, sessionId, cwd, approvalMode });
    }
    const targetId = asText(conversationId || sessionId);
    const { effectivePrompt, effectiveTitle } = await buildCarryOverPrompt(targetId, prompt, title);
    const job = db?.createJob({ provider, sessionId: targetId || null, prompt, status: 'running' });
    const abortCtrl = new AbortController();
    if (job) {
      sending.set(job.id, abortCtrl);
      emit('ai_job_update', job);
    }
    let id, error;
    try {
      const result = await createConversation({ title: effectiveTitle, model, prompt: effectivePrompt, tags }, abortCtrl.signal);
      id = result?.conversationId || result?.conversation?.conversationId || result?.conversation?.id || result?.id;
      if (typeof id !== 'string' || !id) error = 'ConversationService returned no conversation id. Check Antigravity before retrying.';
    } catch {
      error = abortCtrl.signal.aborted ? '已中止本机发送请求，请在 Antigravity 核实是否已接收。' : unavailable;
    } finally {
      if (job) sending.delete(job.id);
    }
    const status = error ? (abortCtrl.signal.aborted ? 'cancelled' : 'failed') : 'completed';
    if (job && !closed) emit('ai_job_update', db.updateJob(job.id, error ? { status, error } : {
      status, sessionId: id, output: 'Created Antigravity conversation ' + id,
    }));
    if (error) return { jobId: job?.id ?? null, status, message: error };
    const message = targetId ? '已携带原会话上下文在 Antigravity 开启续聊会话。' : '已在 Antigravity 创建新会话。';
    return { jobId: job?.id ?? null, status, conversationId: id, sessionId: id, message };
  }

  async function smokeTest() {
    const readable = await readdir(join(home, 'brain')).then(() => true, () => false);
    await Promise.all([listLiveConversations(), ensureCli()]);
    const { connected, message } = connectionStatus();
    return {
      passed: readable || connected, status: readable && connected ? 'ok' : readable || connected ? 'degraded' : 'failed',
      detail: (readable ? 'Local brain readable. ' : 'Local brain unavailable. ') + message,
    };
  }

  async function cancelJob(id) {
    const job = db?.getJob(id);
    if (!job) throw Object.assign(new Error('Job not found'), { statusCode: 404 });
    if (!['running', 'pending', 'queued'].includes(job.status)) return { ok: true, status: job.status, alreadyFinished: true };
    const entry = children.get(id);
    if (entry) {
      entry.stopping ??= killTree(entry.child).catch(() => false);
      if (!await entry.stopping) {
        entry.stopping = null;
        if (entry.child.exitCode != null || entry.child.signalCode != null) {
          return { ok: true, status: await entry.done, alreadyFinished: true };
        }
        throw Object.assign(new Error('Could not terminate Antigravity CLI process tree'), { statusCode: 503 });
      }
      return { ok: true, status: await entry.done };
    }
    const abortCtrl = sending.get(id);
    if (!abortCtrl) throw Object.assign(new Error('没有可中止的本机发送请求'), { statusCode: 409 });
    abortCtrl.abort();
    return { ok: true, status: 'cancelled' };
  }

  function close() {
    for (const { child, finish, stopping } of children.values()) {
      finish(null, 'Undef 已停止，Antigravity CLI 尚未退出。', 'cancelled');
      if (!stopping) killTree(child).catch(() => child?.kill());
    }
    closed = true;
    controller.abort();
  }
  return {
    listSessions, getSession, sendMessage, cancelJob, smokeTest, close, listModels,
    listLiveConversations, createConversation, updateConversation, connectionStatus,
  };
}
