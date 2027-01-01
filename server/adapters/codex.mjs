import { spawn, execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';

const provider = 'codex';
const badRequest = message => Object.assign(new Error(message), { statusCode: 400 });
const date = value => Date.parse(value) || 0;
const iso = ms => new Date(ms).toISOString();
const snippet = (value, length) => value.replace(/\s+/g, ' ').trim().slice(0, length);

// Rollouts can contain very large tool results and images. Read by chunks and
// skip known non-dialogue records before decoding their payloads for the list.
async function* rows(file, summary = false) {
  let partial = '';
  for await (const chunk of createReadStream(file, { encoding: 'utf8', highWaterMark: 256 * 1024 })) {
    const lines = chunk.split('\n');
    lines[0] = partial + lines[0];
    partial = lines.pop();
    for (const line of lines) {
      if (summary && /"type"\s*:\s*"(?:custom_tool_call(?:_output)?|function_call(?:_output)?|additional_tools|world_state|item_completed|reasoning)"/.test(line.slice(0, 180))) continue;
      let row;
      try { row = JSON.parse(line.replace(/^\uFEFF/, '')); } catch { continue; }
      if (row) yield row;
    }
  }
  // A live writer may not have finished the final record yet.
  if (partial) {
    let row;
    try { row = JSON.parse(partial.replace(/^\uFEFF/, '')); } catch { return; }
    if (row) yield row;
  }
}

function textBlocks(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(block =>
    typeof block === 'string' ? block : block?.text ?? '').filter(Boolean).join('\n');
  return '';
}

function toolMessage(p) {
  const output = p.type.endsWith('_output');
  const value = output ? p.output : p.arguments ?? p.input;
  const content = textBlocks(value) || JSON.stringify(value ?? '');
  return {
    role: 'tool', type: p.type, callId: p.call_id, name: p.name,
    content: output ? content : snippet((p.name || 'tool') + ' ' + content, 500),
  };
}

async function parseRollout(file, index, { full = false, includeSystem = false } = {}) {
  const session = { provider, cwd: '', model: '', effort: '', cliVersion: '', messageCount: 0, preview: '' };
  const body = [];
  const messages = [];
  let previous, firstUser, created = 0, updated = 0;
  for await (const { type, payload: p, timestamp } of rows(file.path, !full)) {
    if (!p) continue;
    const time = date(timestamp);
    if (time) {
      created ||= time;
      updated = Math.max(time, updated);
    }
    if (type === 'session_meta') {
      // Forked rollouts can also contain inherited metadata from their parent.
      const id = p.id || p.session_id;
      if (typeof id !== 'string' || !id || (session.id && !file.name.endsWith(id + '.jsonl'))) continue;
      Object.assign(session, {
        id, cwd: p.cwd || '', cliVersion: p.cli_version || '',
        modelProvider: p.model_provider, source: p.source,
      });
      created = date(p.timestamp) || time || created;
    } else if (type === 'turn_context') {
      session.cwd = p.cwd || session.cwd;
      session.model = p.model || session.model;
      session.effort = p.effort || session.effort;
      session.approvalPolicy = p.approval_policy ?? session.approvalPolicy;
    } else if (type === 'token_usage_record' || (type === 'event_msg' && p.type === 'token_count')) {
      const usage = p.thread_token_usage || p.info?.total_token_usage;
      if (usage) session.tokens = {
        input: usage.input_tokens ?? 0, output: usage.output_tokens ?? 0,
        cacheRead: usage.cached_input_tokens ?? 0,
      };
    } else if (type === 'response_item' || type === 'event_msg') {
      let role, content;
      if (type === 'response_item' && p.type === 'message') {
        role = p.role;
        content = textBlocks(p.content).trim();
        if (role === 'user') {
          const cleaned = content.replace(/^<environment_context>[\s\S]*?<\/environment_context>\s*/i, '');
          if (!cleaned || /^(?:<permissions instructions>|# AGENTS\.md instructions for )/i.test(cleaned)) role = 'system';
          else content = cleaned;
        }
      } else if (type === 'event_msg' && ['user_message', 'agent_message'].includes(p.type)) {
        role = p.type === 'user_message' ? 'user' : 'assistant';
        content = textBlocks(p.message ?? p.content).trim();
      } else if (full && ['custom_tool_call', 'function_call', 'custom_tool_call_output', 'function_call_output'].includes(p.type)) {
        messages.push({ ...toolMessage(p), createdAt: timestamp });
      } else if (full && ['task_started', 'task_complete'].includes(p.type)) {
        messages.push({ role: 'event', type: p.type, content: p.last_agent_message || p.type, createdAt: timestamp });
      }
      if (!content) continue;
      if (role === 'user' || role === 'assistant') {
        // Some CLI versions log both an event and an item for the same turn.
        if (previous?.role === role && previous.content === content && previous.type !== type) {
          previous = null;
          continue;
        }
        previous = { role, content, type };
        if (role === 'user') firstUser ||= content;
        session.messageCount++;
        session.preview = snippet(content, 240);
        if (!full) body.push(content);
      } else if (!includeSystem) continue;
      if (full) messages.push({ role, type: p.type, content, createdAt: timestamp });
    }
  }
  if (!session.id) return null;
  const entry = index.get(session.id);
  const cleanTitle = value => value.trim().replace(/^#+\s*/, '').replace(/\s+/gu, ' ');
  const title = cleanTitle(textBlocks(entry?.thread_name)) || cleanTitle(firstUser || session.id);
  const guardian = /^Guardian review\b|<guardian_review>/i;
  const source = session.source;
  if ((typeof source === 'string' && /subagent/i.test(source)) ||
      (source && typeof source === 'object' && Object.hasOwn(source, 'subagent')) ||
      guardian.test(title) || guardian.test(cleanTitle(firstUser || ''))) session.isSubagent = true;
  session.title = [...title.slice(0, 192)].slice(0, 96).join('').toWellFormed();
  session.createdAt = iso(created || file.birthtimeMs || file.mtimeMs);
  session.updatedAt = iso(Math.max(updated, date(entry?.updated_at)) || file.mtimeMs);
  if (full) session.messages = messages;
  return { session, body: body.join('\n'), entry };
}

// Never invoke a .cmd/.ps1 shim with untrusted arguments. For npm installs,
// start the CLI's JavaScript entry point with this Node executable instead.
async function findCli(executable) {
  const candidates = [];
  if (executable) candidates.push(executable);
  else {
    const paths = (process.env.PATH || '').split(delimiter).map(dir => dir.replace(/^"|"$/g, ''));
    if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
      paths.push(join(process.env.LOCALAPPDATA, 'Programs/OpenAI/Codex/bin'));
    }
    for (const dir of paths.filter(isAbsolute)) {
      if (process.platform === 'win32') {
        candidates.push(join(dir, 'codex.exe'), join(dir, 'node_modules/@openai/codex/bin/codex.js'));
      } else candidates.push(join(dir, 'codex'));
    }
  }
  for (const path of candidates) {
    if (!isAbsolute(path) || !(await stat(path).catch(() => null))?.isFile()) continue;
    if (/\.[cm]?js$/i.test(path)) return { command: process.execPath, args: [path] };
    if (process.platform !== 'win32' || /\.exe$/i.test(path)) return { command: path, args: [] };
  }
  return null;
}

function probe(cli, args) {
  return new Promise(resolve => {
    if (!cli) return resolve('');
    execFile(cli.command, [...cli.args, ...args], { windowsHide: true, timeout: 4500, maxBuffer: 65536 },
      (error, out) => resolve(error ? '' : out.trim()));
  });
}

// Only target process handles launched here. POSIX children lead their own groups.
async function killTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return false;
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

export function createCodexAdapter({
  codexHome = join(homedir(), '.codex'), config = {}, db, emit = () => {}, codexExecutable,
} = {}) {
  const home = resolve(codexHome);
  const cache = new Map();
  const pending = new Map();
  const children = new Map();
  let index = new Map(), indexKey, queueProbe, closed = false;

  async function discover() {
    const indexFile = join(home, 'session_index.jsonl');
    const st = await stat(indexFile).catch(() => null);
    const key = st && st.mtimeMs + ':' + st.size;
    if (key !== indexKey) {
      const names = new Map();
      if (st) {
        try {
          for await (const row of rows(indexFile)) if (row.id) names.set(row.id, row);
        } catch { /* Index rotation must not interrupt transcript access. */ }
      }
      index = names;
      indexKey = key;
    }
    const root = join(home, 'sessions');
    const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
    const files = await Promise.all(entries.filter(e => e.isFile() && /^rollout-.*\.jsonl$/.test(e.name)).map(async e => {
      const path = join(e.parentPath, e.name);
      const info = await stat(path).catch(() => null);
      return info && { path, name: e.name, mtimeMs: info.mtimeMs, birthtimeMs: info.birthtimeMs, size: info.size };
    }));
    return files.filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs);
  }

  function summary(file) {
    const prior = cache.get(file.path);
    const entry = index.get(prior?.session.id);
    if (prior && prior.size === file.size && prior.mtimeMs === file.mtimeMs &&
        prior.entry?.thread_name === entry?.thread_name && prior.entry?.updated_at === entry?.updated_at) return prior.session;
    if (pending.has(file.path)) return pending.get(file.path);
    const reading = parseRollout(file, index).catch(() => null).then(result => {
      if (!result || closed) return null;
      const { session, body, entry } = result;
      db?.indexDocument({ id: session.id, kind: 'session', provider, title: session.title, body, updatedAt: session.updatedAt });
      cache.set(file.path, { size: file.size, mtimeMs: file.mtimeMs, session, entry });
      return session;
    }).finally(() => pending.delete(file.path));
    pending.set(file.path, reading);
    return reading;
  }

  function withStatus(session, file, running) {
    const active = running?.has(session.id) || Date.now() - file.mtimeMs < 90_000;
    return { ...session, status: active ? 'running' : 'idle' };
  }

  async function listSessions({ limit = 80, q = '', includeSubagents = false } = {}) {
    const files = await discover();
    const paths = new Set(files.map(f => f.path));
    for (const [path, { session }] of cache) {
      if (!closed && !paths.has(path)) {
        cache.delete(path);
        db?.removeDocument({ id: session.id, kind: 'session', provider });
      }
    }
    const matches = new Map();
    const hidden = new Set();
    const query = q.trim().toLowerCase();
    for (const file of files) {
      if (closed || matches.size >= limit) break;
      const session = await summary(file);
      if (!session || matches.has(session.id)) continue;
      if (query && ![session.title, session.preview, session.cwd, session.id].join('\n').toLowerCase().includes(query)) continue;
      if (!includeSubagents && session.isSubagent) {
        hidden.add(session.id);
        continue;
      }
      matches.set(session.id, { session, file });
    }
    if (closed) return [];
    const running = db?.runningSessionIds(provider);
    const page = [...matches.values()].map(({ session, file }) => withStatus(session, file, running))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    Object.defineProperty(page, 'hiddenSubagents', { value: hidden.size });
    return page;
  }

  async function getSession(id, { includeSystem = false } = {}) {
    // Only read paths discovered on disk. Never join a user-supplied id to home.
    const files = await discover();
    for (const file of files) {
      if (closed) return null;
      const prior = cache.get(file.path);
      const suffix = file.name.match(/-([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.jsonl$/i)?.[1];
      const knownId = prior?.session.id || suffix;
      if (knownId && knownId !== id) continue;
      const result = await parseRollout(file, index, { full: true, includeSystem }).catch(() => null);
      if (!closed && result?.session.id === id) return withStatus(result.session, file, db?.runningSessionIds(provider));
    }
    return null;
  }

  async function sendMessage({ sessionId, cwd, prompt, mode = 'queue', approvalMode }) {
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.includes('\0')) throw badRequest('A text prompt is required.');
    if (sessionId != null && (typeof sessionId !== 'string' || !/^[\w][\w.-]{0,255}$/.test(sessionId))) throw badRequest('Invalid Codex session id.');
    if (!['queue', 'exec'].includes(mode)) throw badRequest('Codex mode must be queue or exec.');
    const effectiveApproval = approvalMode ?? config?.codexApprovalMode;
    cwd ||= config.workspaceRoot || process.cwd();
    if (typeof cwd !== 'string' || !isAbsolute(cwd) || /^[/\\]{2}/.test(cwd) || !(await stat(cwd).catch(() => null))?.isDirectory()) {
      throw badRequest('Specify an existing local workspace directory.');
    }
    const cli = await findCli(codexExecutable);
    if (!cli || !db) throw Object.assign(new Error('Codex CLI or job database unavailable.'), { statusCode: 503 });
    const protect = prompt.startsWith('-');
    let args;
    if (sessionId && mode === 'queue') {
      // The desktop distribution switched to named arguments. Probe once and
      // never retry a send, which could enqueue the same task twice.
      queueProbe ??= probe(cli, ['queue', '--help']).then(s => /--thread\b/.test(s) && /--message\b/.test(s));
      if (await queueProbe) args = ['queue', '--thread', sessionId, '--message=' + prompt, '--resume'];
      else args = protect ? ['queue', '--resume', '--', sessionId, prompt] : ['queue', sessionId, prompt, '--resume'];
    } else {
      args = sessionId
        ? ['exec', 'resume', sessionId]
        : ['exec', ...(effectiveApproval === 'auto' ? ['--approve-for-me'] : []), '-C', cwd, '--skip-git-repo-check'];
      if (protect || (!sessionId && ['resume', 'fork', 'review', 'help'].includes(prompt))) args.push('--');
      args.push(prompt);
    }
    if (closed) throw Object.assign(new Error('Codex adapter closed.'), { statusCode: 503 });
    const job = db.createJob({ provider, sessionId, cwd, prompt, status: 'running' });
    emit('ai_job_update', job);
    const logs = { output: '', error: '' };
    let finished = false;
    let child;
    const done = Promise.withResolvers();
    const entry = { finish, done: done.promise };
    function finish(code, error, status = code === 0 ? 'completed' : 'failed') {
      if (finished || closed) return;
      finished = true;
      children.delete(job.id);
      if (error) logs.error += '\n' + error;
      emit('ai_job_update', db.updateJob(job.id, {
        ...logs, exitCode: code, status,
      }));
      done.resolve(status);
    }
    try {
      const env = { ...process.env, CODEX_HOME: home };
      delete env.ANTIGRAVITY_CSRF_TOKEN;
      child = spawn(cli.command, [...cli.args, ...args], {
        shell: false, cwd, env, detached: process.platform !== 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
      entry.child = child;
      children.set(job.id, entry);
      for (const [stream, field] of [[child.stdout, 'output'], [child.stderr, 'error']]) {
        stream.setEncoding('utf8').on('data', chunk => {
          if (finished || closed) return;
          logs[field] = (logs[field] + chunk).slice(-1024 * 1024);
          emit('ai_job_update', db.updateJob(job.id, { [field]: logs[field] }));
        });
      }
      child.once('error', err => finish(null, 'Codex could not start: ' + err.code));
      child.once('close', async (code, signal) => {
        // taskkill may complete after the CLI closes its pipes.
        if (await entry.stopping) finish(code, null, 'cancelled');
        else finish(code, signal);
      });
    } catch (err) {
      finish(null, 'Codex could not start: ' + err.code);
    }
    return { jobId: job.id, status: finished ? 'failed' : 'running' };
  }

  async function cancelJob(jobId) {
    const job = db.getJob(jobId);
    if (!job) throw Object.assign(new Error('Job not found'), { statusCode: 404 });
    const finished = status => ({ ok: true, status, alreadyFinished: true });
    if (!['running', 'pending', 'queued'].includes(job.status)) return finished(job.status);
    const entry = children.get(jobId);
    if (!entry) throw Object.assign(new Error('No managed Codex process for this job'), { statusCode: 409 });
    entry.stopping ??= killTree(entry.child).catch(() => false);
    if (!await entry.stopping) {
      entry.stopping = null;
      if (entry.child.exitCode != null || entry.child.signalCode != null) return finished(await entry.done);
      throw Object.assign(new Error('Could not terminate Codex process tree'), { statusCode: 503 });
    }
    return { ok: true, status: await entry.done };
  }

  async function smokeTest() {
    const readable = await readdir(home).then(() => true, () => false);
    const version = await probe(await findCli(codexExecutable), ['--version']);
    return {
      passed: readable, status: !readable ? 'failed' : version ? 'ok' : 'degraded',
      detail: [readable ? 'Codex home readable' : 'Codex home unavailable', version || 'CLI unavailable (read-only)'].join('. '),
    };
  }

  function close() {
    for (const { child, finish, stopping } of children.values()) {
      finish(null, 'Undef 已停止，Codex 尚未退出。');
      if (!stopping) killTree(child).catch(() => child.kill());
    }
    closed = true;
  }
  return { listSessions, getSession, sendMessage, cancelJob, smokeTest, close };
}

