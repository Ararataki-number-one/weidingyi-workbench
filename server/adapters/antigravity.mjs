import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const provider = 'antigravity';
const setup = '本地会话记录可直接浏览；如需从 Undef 实时向 Antigravity 发送消息，请在「机房与设置」配置本机 Antigravity 服务地址与 CSRF Token。';
const unavailable = 'Antigravity 服务暂时不可用。' + setup;
const badRequest = message => Object.assign(new Error(message), { statusCode: 400 });
const asText = value => typeof value === 'string' ? value.trim() : '';
const snippet = (value, length) => value.replace(/\s+/g, ' ').trim().slice(0, length);
const zeroTokens = () => ({ input: 0, output: 0, cacheRead: 0 });
const iso = ms => new Date(ms).toISOString();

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
  antigravityHome = join(homedir(), '.gemini', 'antigravity'), config = {}, db, emit = () => {},
  fetchImpl = globalThis.fetch,
} = {}) {
  const home = resolve(antigravityHome);
  const brain = join(home, 'brain');
  const cache = new Map();
  const pending = new Map();
  const controller = new AbortController();
  const sending = new Map();
  let closed = false;
  let connection = { connected: false, message: '尚未检查 Antigravity 连接。' };
  let titles = new Map(), titleVersion;

  // Opening the optional database is synchronous. Re-read it only when its
  // main file or WAL changes, and retry on the next request after a lock.
  async function getTitles() {
    const path = join(home, 'conversation_summaries.db');
    const [main, wal] = await Promise.all([path, path + '-wal'].map(file => stat(file).catch(() => null)));
    if (!main) return new Map();
    const version = [main.mtimeMs, main.size, wal?.mtimeMs, wal?.size].join(':');
    if (titleVersion === version) return titles;
    const next = readTitles(path);
    if (!next) return new Map();
    titleVersion = version;
    titles = next;
    return titles;
  }

  function credentials() {
    const address = config.antigravity?.lsAddress || process.env.ANTIGRAVITY_LS_ADDRESS;
    const token = config.antigravity?.csrfToken || process.env.ANTIGRAVITY_CSRF_TOKEN;
    return address && token ? { address, token } : null;
  }
  function connectionStatus() {
    return credentials() ? { configured: true, ...connection } : { configured: false, connected: false, message: setup };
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
    const entries = await readdir(brain, { withFileTypes: true }).catch(() => []);
    const files = await Promise.all(entries.filter(e => e.isDirectory() && (!onlyId || onlyId === e.name)).map(async e => {
      const path = join(brain, e.name, '.system_generated', 'logs', 'transcript.jsonl');
      const st = await stat(path).catch(() => null);
      return st?.isFile() && { id: e.name, path, size: st.size, birthtimeMs: st.birthtimeMs, mtimeMs: st.mtimeMs };
    }));
    return files.filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs);
  }

  async function summary(file, title, live) {
    const name = asText(live?.title) || asText(live?.annotations?.title) || title || '';
    const previous = cache.get(file.id);
    if (previous && previous.mtimeMs === file.mtimeMs && previous.size === file.size && previous.name === name) {
      return previous.session;
    }
    if (pending.has(file.id)) return pending.get(file.id);
    const reading = parseTranscript(file).catch(() => null).then(result => {
      if (!result || closed) return null;
      const { session, body } = result;
      db?.indexDocument({
        id: file.id, kind: 'session', provider, title: name || session.title || file.id, body, updatedAt: session.updatedAt,
      });
      cache.set(file.id, { size: file.size, mtimeMs: file.mtimeMs, session, name });
      return session;
    }).finally(() => pending.delete(file.id));
    pending.set(file.id, reading);
    return reading;
  }

  async function listSessions({ limit = 80, q = '' } = {}) {
    const [files, live, titles] = await Promise.all([discover(), liveById(), getTitles()]);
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
      const item = merge(session, titles.get(session.id), live.get(session.id), mtimeMs, running);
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

  async function sendMessage({ prompt, title, model, tags, conversationId }) {
    if (!asText(prompt)) throw badRequest('A text prompt is required.');
    if (!credentials()) return { jobId: null, status: 'not_configured', message: setup };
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
    const job = db?.createJob({ provider, sessionId: conversationId, prompt, status: 'running' });
    const pending = new AbortController();
    if (job) {
      sending.set(job.id, pending);
      emit('ai_job_update', job);
    }
    let id, error;
    try {
      const result = await createConversation({ title: effectiveTitle, model, prompt: effectivePrompt, tags }, pending.signal);
      id = result?.conversationId || result?.conversation?.conversationId || result?.conversation?.id || result?.id;
      if (typeof id !== 'string' || !id) error = 'ConversationService returned no conversation id. Check Antigravity before retrying.';
    } catch {
      error = pending.signal.aborted ? '已中止本机发送请求，请在 Antigravity 核实是否已接收。' : unavailable;
    } finally {
      if (job) sending.delete(job.id);
    }
    const status = error ? (pending.signal.aborted ? 'cancelled' : 'failed') : 'completed';
    if (job && !closed) emit('ai_job_update', db.updateJob(job.id, error ? { status, error } : {
      status, sessionId: id, output: 'Created Antigravity conversation ' + id,
    }));
    if (error) return { jobId: job?.id ?? null, status, message: error };
    const message = conversationId ? '已携带原会话上下文在 Antigravity 开启续聊会话。' : '已在 Antigravity 创建新会话。';
    return { jobId: job?.id ?? null, status, conversationId: id, sessionId: id, message };
  }

  async function smokeTest() {
    const readable = await readdir(brain).then(() => true, () => false);
    await listLiveConversations();
    const { connected, message } = connectionStatus();
    return {
      passed: readable || connected, status: readable && connected ? 'ok' : readable || connected ? 'degraded' : 'failed',
      detail: (readable ? 'Local brain readable. ' : 'Local brain unavailable. ') + message,
    };
  }

  function cancelJob(id) {
    const job = db?.getJob(id);
    if (!job) throw Object.assign(new Error('Job not found'), { statusCode: 404 });
    if (job.status !== 'running') return { ok: true, status: job.status, alreadyFinished: true };
    const pending = sending.get(id);
    if (!pending) throw Object.assign(new Error('没有可中止的本机发送请求'), { statusCode: 409 });
    pending.abort();
    return { ok: true, status: 'cancelled' };
  }

  function close() {
    closed = true;
    controller.abort();
  }
  return {
    listSessions, getSession, sendMessage, cancelJob, smokeTest, close,
    listLiveConversations, createConversation, updateConversation, connectionStatus,
  };
}
