import { createServer as httpServer } from 'node:http';
import { existsSync } from 'node:fs';
import { readFile, realpath, readdir, open, lstat } from 'node:fs/promises';
import { hostname, homedir, networkInterfaces } from 'node:os';
import { createMediaAdapter } from './adapters/media.mjs';
import { createVideoLyricsAdapter } from './adapters/video-lyrics.mjs';
import { createWeatherAdapter } from './adapters/weather.mjs';
import { createUpdaterAdapter } from './adapters/updater.mjs';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createConfig, defaultDataDir, root } from './config.mjs';
import { createAuth } from './auth.mjs';
import { createDb } from './db.mjs';
import { createCodexAdapter } from './adapters/codex.mjs';
import { createAntigravityAdapter } from './adapters/antigravity.mjs';
import { createSystemAdapter } from './adapters/system.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { bounded, createRemoteAdapter } from './adapters/remote.mjs';
import { createDeskboxAdapter } from './adapters/deskbox.mjs';
import { createNativeDeskboxAdapter } from './adapters/native-deskbox.mjs';
import { createNativeIslandAdapter } from './adapters/native-island.mjs';
import { DatabaseSync } from 'node:sqlite';
import { createUpstreamAdapter } from './adapters/upstream.mjs';
import { createTunnelAdapter } from './adapters/tunnel.mjs';
import { createMeshCentralAdapter } from './adapters/meshcentral.mjs';
import pkg from '../package.json' with { type: 'json' };

function fail(statusCode, message) {
  throw Object.assign(new Error(message), { statusCode });
}
function json(res, data, status = 200) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > 2 * 1024 * 1024) fail(413, 'Body exceeds 2 MiB');
    chunks.push(chunk);
  }
  if (!size) return {};
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { fail(400, 'Malformed JSON'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Expected a JSON object');
  return body;
}
function limitOf(query, fallback = 50) {
  const value = Number(query.get('limit') ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > 500) fail(400, 'Invalid limit');
  return value;
}
function decode(value) {
  try { return decodeURIComponent(value); } catch { fail(400, 'Invalid URL encoding'); }
}

const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2',
};
async function serveStatic(webRoot, path, req, res) {
  if (!['GET', 'HEAD'].includes(req.method)) fail(405, 'Method not allowed');
  const file = path === '/' ? 'index.html' : decode(path.slice(1));
  if (file.split('/').some(part => !part || part.startsWith('.') || /[\\:\0]/.test(part))) fail(404, 'Not found');
  const base = await realpath(webRoot);
  const target = await realpath(join(base, file));
  const rel = relative(base, target);
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) fail(403, 'Forbidden');
  const body = await readFile(target);
  res.writeHead(200, { 'Content-Type': types[extname(target).toLowerCase()] || 'application/octet-stream',
    'Content-Length': body.length });
  res.end(req.method === 'HEAD' ? undefined : body);
}

function localNetwork() {
  const addresses = Object.values(networkInterfaces()).flat().filter(Boolean);
  const hosts = new Set(['127.0.0.1', 'localhost', '[::1]', hostname().toLowerCase()]);
  const ips = new Set();
  for (const { address, family, internal } of addresses) {
    hosts.add(family === 'IPv6' ? '[' + address + ']' : address);
    if (!internal && family === 'IPv4' && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(address)) {
      ips.add(address);
    }
  }
  return { hosts, ips: [...ips].sort((a, b) => Number(a.startsWith('100.')) - Number(b.startsWith('100.'))) };
}

// Check the destination as well as the peer. A browser on this PC also
// reaches the Hub over loopback when a different website initiates a request.
const EXTENSION_ORIGIN_RE = /^(?:chrome-extension|moz-extension|extension):\/\/[a-z0-9-]+$/i;

function checkOrigin(req, hosts, extraHost = null, { allowExtension = false } = {}) {
  const host = req.headers.host?.toLowerCase();
  if (!host || /[\\/@\s?#]/.test(host)) fail(400, 'Invalid Host');
  let destination;
  try { destination = new URL('http://' + host); } catch { fail(400, 'Invalid Host'); }
  if (!hosts.has(destination.hostname) && (!extraHost || destination.hostname !== extraHost)) fail(403, 'Unknown Hub host');
  const origin = req.headers.origin;
  const isAllowedExt = Boolean(allowExtension && origin && EXTENSION_ORIGIN_RE.test(origin));
  if (origin && !isAllowedExt) {
    let originUrl;
    try { originUrl = new URL(origin); } catch { fail(403, 'Invalid Origin'); }
    if (originUrl.host.toLowerCase() !== host) fail(403, 'Cross-origin requests are disabled');
  }
  if (!isAllowedExt && ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']) &&
      !(req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate')) fail(403, 'Cross-site request');
  return isAllowedExt ? origin : '';
}

const localDate = d => [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'),
  String(d.getDate()).padStart(2, '0')].join('-');
const tokenNumber = n => Number.isSafeInteger(Number(n)) && n > 0 ? Number(n) : 0;

// Summary timestamps only describe the last message. Read the providers' dated
// counters so resuming a thread never moves its historical usage into today.
async function dailyCounters(path, provider, id, mtimeMs) {
  const totals = new Map();
  let previous = 0;
  const handle = await open(path, 'r');
  try {
    for await (const line of handle.readLines()) {
      if (provider === 'codex' && !/session_meta|token_count|token_usage_record/.test(line.slice(0, 220))) continue;
      let row;
      try { row = JSON.parse(line.replace(/^\uFEFF/, '')); } catch { continue; }
      let count;
      if (provider === 'codex') {
        const p = row?.payload;
        if (!p) continue;
        if (row.type === 'session_meta') {
          id ||= p.id || p.session_id;
          continue;
        }
        if (row.type !== 'token_usage_record' && !(row.type === 'event_msg' && p.type === 'token_count')) continue;
        const usage = p.thread_token_usage || p.info?.total_token_usage;
        if (!usage) continue;
        const total = tokenNumber(usage.total_tokens) || tokenNumber(usage.input_tokens) + tokenNumber(usage.output_tokens);
        count = total > previous ? total - previous : 0;
        if (total > previous) previous = total;
      } else {
        if (!['PLANNER_RESPONSE', 'USER_INPUT', 'ERROR_MESSAGE'].includes(row?.type)) continue;
        count = tokenNumber(row.input_tokens) + tokenNumber(row.output_tokens);
      }
      if (!count) continue;
      const date = localDate(new Date(Date.parse(row.timestamp ?? row.created_at) || mtimeMs));
      totals.set(date, (totals.get(date) || 0) + count);
    }
  } finally { await handle.close(); }
  return { id: provider + ':' + (id || path), totals };
}

function createUsageReader({
  codexHome = join(homedir(), '.codex'), antigravityHome, antigravityCliHome,
}) {
  const explicitAg = antigravityHome != null;
  const agHome = antigravityHome ?? join(homedir(), '.gemini', 'antigravity');
  const agCliHome = antigravityCliHome ?? (explicitAg ? null : join(homedir(), '.gemini', 'antigravity-cli'));
  const cache = new Map();
  let pending;
  async function collect() {
    const now = new Date();
    const first = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
    const days = Array.from({ length: 7 }, (_, offset) => {
      const date = localDate(new Date(first.getFullYear(), first.getMonth(), first.getDate() + offset));
      return { date, label: date.slice(5), tokens: 0, sessions: 0 };
    });
    const files = [], seen = new Set();
    const sessions = join(codexHome, 'sessions');
    const brains = [join(agHome, 'brain'), ...(agCliHome && agCliHome !== agHome ? [join(agCliHome, 'brain')] : [])];
    async function consider(path, provider, id) {
      const info = await lstat(path).catch(() => null);
      if (info?.isFile() && info.mtimeMs >= first)
        files.push({ path, provider, id, mtimeMs: info.mtimeMs, size: info.size });
    }
    const rollouts = await readdir(sessions, { recursive: true, withFileTypes: true }).catch(() => []);
    await Promise.all(rollouts.filter(e => e.isFile() && /^rollout-.*\.jsonl$/.test(e.name))
      .map(e => consider(join(e.parentPath, e.name), 'codex')));
    for (const brain of brains) {
      const conversations = await readdir(brain, { withFileTypes: true }).catch(() => []);
      await Promise.all(conversations.filter(e => e.isDirectory()).map(e =>
        consider(join(brain, e.name, '.system_generated', 'logs', 'transcript.jsonl'), 'antigravity', e.name)));
    }
    const current = new Set(files.map(file => file.path));
    for (const path of cache.keys()) if (!current.has(path)) cache.delete(path);
    for (const { path, provider, id, mtimeMs, size } of files.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
      let entry = cache.get(path);
      if (!entry || entry.mtimeMs !== mtimeMs || entry.size !== size) {
        const data = await dailyCounters(path, provider, id, mtimeMs).catch(() => null);
        if (!data) continue;
        entry = { ...data, mtimeMs, size };
        cache.set(path, entry);
      }
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      for (const day of days) {
        const tokens = entry.totals.get(day.date);
        if (tokens) { day.tokens += tokens; day.sessions++; }
      }
    }
    const todayTokens = days.at(-1).tokens;
    // Illustrative blended rate of $1 per million tokens, independent of subscription billing.
    return { todayTokens, weekTokens: days.reduce((n, d) => n + d.tokens, 0),
      estimatedUsd: todayTokens / 1e6, days };
  }
  return () => pending ??= collect().finally(() => { pending = null; });
}

export function createServer(options = {}) {
  const { dataDir = defaultDataDir, webRoot = join(root, 'web'), background = true } = options;
  const { config, publicConfig, saveConfig } = createConfig(options);
  const auth = createAuth({ dataDir });
  const db = createDb({ dataDir });
  const clients = new Set();
  const started = Date.now();
  let network = localNetwork(), closed = false;
  const server = httpServer((req, res) => {
    route(req, res).catch(error => {
      if (res.headersSent) { res.destroy(); return; }
      const status = error.statusCode || ({ ENOENT: 404, ENOTDIR: 404, EISDIR: 404, EPERM: 403, EACCES: 403,
        EEXIST: 409, EINVAL: 400, ENAMETOOLONG: 400 })[error.code] || 500;
      const message = error.statusCode ? error.message : status === 404 ? 'Not found' :
        status === 403 ? 'Access denied' : status === 500 ? 'Internal error' : 'Invalid request';
      json(res, { error: message }, status);
    });
  });
  const getPort = () => server.address()?.port ?? config.port;
  const tunnel = createTunnelAdapter({ getPort, emit, dataDir });
  const meshcentral = createMeshCentralAdapter({ emit });
  const urls = () => {
    const base = [...network.ips, '127.0.0.1'].map(ip => 'http://' + ip + ':' + getPort());
    const pub = tunnel.getPublicUrl();
    return pub ? [pub, ...base] : base;
  };
  const system = createSystemAdapter({ config, getPort, background });
  const deskbox = createDeskboxAdapter({ config, saveConfig });
  const nativeIsland = createNativeIslandAdapter({ fetchImpl: options.fetchImpl, ...options.nativeIsland });
  const nativeDeskbox = createNativeDeskboxAdapter({ historyDir: dataDir, ...options.nativeDeskbox });
  const remote = createRemoteAdapter({ mockWorker: options.mockWorker, config, deskbox, db, getPort });
  const codex = createCodexAdapter({ ...options, config, db, emit });
  const media = createMediaAdapter(options);
  const videoLyrics = createVideoLyricsAdapter({
    media,
    fetchImpl: options.fetchImpl,
    getConfig: () => config,
    getPort,
    mockAudioWorker: options.mockAudioWorker,
    mockRecognize: options.mockRecognize,
    mockFetchLyrics: options.mockFetchLyrics,
    mockTranscribe: options.mockTranscribe,
    mockStreamingSession: options.mockStreamingSession,
    mockLyricSearch: options.mockLyricSearch,
    mockAfp: options.mockAfp,
    mockAudioAi: options.mockAudioAi,
    mockAgyCli: options.mockAgyCli,
    mockAcrCloud: options.mockAcrCloud,
    asrDir: options.asrDir ?? (options.mockAudioWorker ? join(dataDir, 'empty-asr') : undefined),
    afpDir: options.afpDir ?? (options.mockAudioWorker ? join(dataDir, 'empty-afp') : undefined),
    agyExecutable: options.agyExecutable,
    disableOverlay: options.disableOverlay ?? Boolean(options.mockAudioWorker),
  });
  const { weather } = createWeatherAdapter(options);
  const updater = createUpdaterAdapter({ ...options, emit });
  const usage7d = createUsageReader(options);
  let cliCheck, cliCheckedAt = 0;
  function cliReady() {
    if (Date.now() - cliCheckedAt > 60000) {
      cliCheckedAt = Date.now();
      cliCheck = codex.smokeTest().then(result => result.status === 'ok', () => false);
    }
    return cliCheck;
  }
  const antigravity = createAntigravityAdapter({ ...options, config, db, emit });
  const adapters = { db_fts5: db, codex_adapter: codex, antigravity_adapter: antigravity,
    system_adapter: system, deskbox_adapter: deskbox, remote_adapter: remote, auth_qr: auth };
  const upstream = createUpstreamAdapter({ config, dataDir, remote, adapters, fetchImpl: options.fetchImpl });
  const providers = new Map([['codex', codex], ['antigravity', antigravity]]);

  function broadcast(message) {
    for (const res of clients) {
      if (res.destroyed || res.writableLength > 4 * 1024 * 1024) {
        clients.delete(res);
        res.destroy();
      } else res.write(message);
    }
  }
  function emit(type, payload) {
    if (clients.size) broadcast('event: ' + type + '\ndata: ' + JSON.stringify(payload) + '\n\n');
  }
  function update(key, value) {
    emit('state_update', { key, value });
    return value;
  }
  function clipboard(value) {
    emit('clipboard_update', value);
    return value;
  }
  const streams = new Set();
  const imageOptions = query => ({ maxWidth: query.get('maxWidth'), quality: query.get('quality') });

  async function streamFrames(res, query) {
    const period = 1000 / bounded(query.get('fps'), 5, 1, 15);
    const controller = new AbortController();
    const { signal } = controller;
    const options = { ...imageOptions(query), fresh: true, signal };
    function stop() {
      streams.delete(stop);
      controller.abort();
      if (!res.destroyed) res.destroy();
    }
    streams.add(stop);
    res.once('close', stop);
    const ready = () => !signal.aborted && !res.destroyed && !res.writableEnded;
    try {
      while (ready()) {
        const start = performance.now();
        if (!res.writableNeedDrain && res.writableLength < 2 * 1024 * 1024) {
          const image = await remote.captureScreenshot(options);
          if (!ready()) break;
          // Wait for the first successful capture so platform errors remain JSON.
          if (!res.headersSent) res.writeHead(200, {
            'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
            'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no',
          });
          res.write('--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ' + image.length + '\r\n\r\n');
          res.write(image);
          res.write('\r\n');
        }
        await sleep(Math.max(1, Math.ceil(period - (performance.now() - start))), undefined, { signal });
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      streams.delete(stop);
      res.off('close', stop);
    }
  }

  function disconnect() {
    for (const stop of streams) stop();
    for (const res of clients) res.end();
    clients.clear();
  }

  let summaries = [], refreshing, lastRefresh = 0;
  const seenSessions = new Map();
  let sessionTrackerReady = false;
  let recentSessionEvent = null;
  let nativeBoxCount = 0, nativeBoxCheckedAt = 0;
  const shortText = (text, max = 36) => [...String(text ?? '').slice(0, 512).replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ')
    .trim().replace(/^#+\s*/, '')].slice(0, max).join('');
  const byTime = (a, b) => b.updatedAt.localeCompare(a.updatedAt);
  function combine(groups) {
    const rows = groups.flat().sort(byTime);
    Object.defineProperty(rows, 'hiddenSubagents', { value: groups[0].hiddenSubagents ?? 0 });
    return rows;
  }
  function trackSessionEvents(list) {
    const activeKeys = new Set();
    const nowIso = new Date().toISOString();
    const recentJobs = sessionTrackerReady ? db.listJobs(20) : [];
    for (const item of list) {
      if (item.isSubagent) continue;
      const key = item.provider + ':' + item.id;
      activeKeys.add(key);
      const prev = seenSessions.get(key);
      seenSessions.set(key, { status: item.status, updatedAt: item.updatedAt, messageCount: item.messageCount || 0 });
      if (!sessionTrackerReady) continue;
      const finishedTransition = prev?.status === 'running' && item.status !== 'running';
      const failedTransition = ['failed', 'error'].includes(item.status) && prev?.status !== item.status;
      if (!finishedTransition && !failedTransition) continue;
      // Avoid firing a duplicate alert if a Hub-launched job for this same session just completed.
      const recentlyNotifiedByJob = recentJobs.some(j =>
        j.provider === item.provider && j.sessionId === item.id &&
        ['completed', 'failed', 'error', 'cancelled'].includes(j.status) &&
        Date.now() - Date.parse(j.updatedAt || j.createdAt || '') < 150_000,
      );
      if (recentlyNotifiedByJob) continue;
      const event = {
        id: 'session:' + item.provider + ':' + item.id + ':' + item.updatedAt,
        provider: item.provider,
        sessionId: item.id,
        title: shortText(item.title, 48) || (item.provider === 'codex' ? 'Codex 会话' : 'Antigravity 会话'),
        preview: shortText(item.preview, 120),
        status: ['failed', 'error'].includes(item.status) ? 'failed' : 'completed',
        updatedAt: nowIso,
      };
      recentSessionEvent = event;
      if (!closed) emit('ai_session_event', event);
    }
    for (const key of seenSessions.keys()) if (!activeKeys.has(key)) seenSessions.delete(key);
    sessionTrackerReady = true;
  }
  function refreshSessions(maxAge = 0) {
    if (Date.now() - lastRefresh < maxAge) return Promise.resolve(summaries);
    refreshing ??= Promise.all([...providers.values()].map(adapter => adapter.listSessions()))
      .then(groups => {
        summaries = combine(groups);
        lastRefresh = Date.now();
        trackSessionEvents(summaries);
        if (clients.size && !closed) emit('island_update', island());
        return summaries;
      }).finally(() => { refreshing = null; });
    return refreshing;
  }
  async function refreshNativeBoxCount() {
    if (Date.now() - nativeBoxCheckedAt < 15_000) return nativeBoxCount;
    nativeBoxCheckedAt = Date.now();
    try {
      const st = await nativeDeskbox.getState();
      if (st?.installed && Array.isArray(st.widgets)) {
        nativeBoxCount = st.widgets.filter(w =>
          w && w.visible !== false && !w.disabled && (w.mappedFolderPath || w.managedFolderName),
        ).length;
      } else {
        nativeBoxCount = 0;
      }
    } catch {
      nativeBoxCount = 0;
    }
    return nativeBoxCount;
  }
  function island(counts = db.counts(), compact = false) {
    const { cpu, memory, network } = system.getMetrics();
    const active = summaries.filter(item => item.status === 'running');
    const codex = active.filter(item => item.provider === 'codex').length;
    const ai = { active: active.length, codex, antigravity: active.length - codex,
      runningJobs: counts.runningJobs };
    const load = { cpu: { percent: cpu.percent }, memory: { percent: memory.percent } };
    // Native widgets can persist the entire polling response. Allowlist each
    // field so new telemetry and personal previews stay out of those caches.
    if (compact) return { ai, ...load, network: { rxBps: network.rxBps, txBps: network.txBps } };
    return {
      ai: { ...ai, preview: summaries[0]?.preview ?? '' },
      ...load, network,
      clipboard: { count: counts.clipboard, preview: counts.preview ?? '' },
    };
  }
  function widgetMetrics() {
    const { gpu } = system.getMetrics();
    const service = ({ ready, running }) => ({ ready: !!ready, running: !!running });
    return { ...island(db.counts(), true),
      gpu: { percent: gpu?.percent ?? null, available: Number.isFinite(gpu?.percent) },
      tunnel: service(tunnel.status()), meshcentral: service(meshcentral.status()) };
  }

  // Project only the fields needed by the plugin. A completed long-running
  // job or the oldest active one can be outside any recent listJobs page.
  let feedDb, firstRunning, latestEvent;
  function islandFeed() {
    if (!feedDb) {
      feedDb = new DatabaseSync(join(dataDir, 'symhub.sqlite'), { readOnly: true });
      const jobs = "SELECT id,provider,session_id,status,updated_at FROM ai_jobs WHERE provider IN ('codex','antigravity') AND ";
      firstRunning = feedDb.prepare(jobs + "status='running' ORDER BY created_at,rowid LIMIT 1");
      latestEvent = feedDb.prepare(jobs + "status IN ('completed','failed') AND updated_at BETWEEN ? AND ? ORDER BY updated_at DESC,rowid DESC LIMIT 1");
    }
    const now = Date.now();
    const active = firstRunning.get();
    const event = latestEvent.get(new Date(now - 60000).toISOString(), new Date(now).toISOString());
    const job = row => {
      if (!row) return { id: '', provider: '', sessionId: '', title: '' };
      const session = summaries.find(s => s.id === row.session_id && s.provider === row.provider);
      return {
        id: row.id, provider: row.provider, sessionId: row.session_id || '',
        title: shortText(session?.title) || (row.provider === 'codex' ? 'Codex 任务' : 'Antigravity 任务'),
      };
    };
    const jobEventTime = event?.updated_at ? Date.parse(event.updated_at) || 0 : 0;
    const sessionEventTime = recentSessionEvent?.updatedAt ? Date.parse(recentSessionEvent.updatedAt) || 0 : 0;
    const useSessionEvent = Boolean(recentSessionEvent && now - sessionEventTime <= 60000 && sessionEventTime >= jobEventTime);
    const lastEvent = useSessionEvent
      ? {
          id: recentSessionEvent.id,
          provider: recentSessionEvent.provider,
          sessionId: recentSessionEvent.sessionId,
          title: shortText(recentSessionEvent.title),
          status: recentSessionEvent.status,
        }
      : { ...job(event), status: event?.status ?? '' };
    const sessions = summaries.filter(s => !s.isSubagent).slice(0, 4).map(({ id, provider, status, title }) =>
      ({ id: id.slice(0, 128), provider, status, title: shortText(title) }));
    // Each polling client deduplicates by the same stable job/session event id.
    return { ...widgetMetrics(), activeJob: job(active), sessions, lastEvent };
  }
  function overview() {
    const counts = db.counts();
    return { ...island(counts), deskboxCount: nativeBoxCount || deskbox.listBoxes().length, todos: counts.todos, notes: counts.notes,
      upstreamUpdates: upstream.updateCount(), antigravity: antigravity.connectionStatus(),
      tunnel: tunnel.status(), meshcentral: meshcentral.status() };
  }

  // Track roots and subdirectories visited by DeskBox. Refresh from disk
  // when searching, without walking entire workspaces on every keystroke.
  const folders = new Map();
  function syncFiles() {
    const docs = [];
    for (const { box, files } of folders.values()) {
      for (const file of files) docs.push({ id: box.id + '/' + file.relPath, title: file.name,
        body: box.name + '/' + file.relPath, updatedAt: file.mtime });
    }
    db.reindex('file', 'deskbox', docs);
  }
  async function loadFiles(id, subpath = '') {
    const box = deskbox.listBoxes().find(b => b.id === id);
    const files = await deskbox.listFiles(id, subpath);
    if (box && deskbox.listBoxes().some(b => b.id === box.id && b.path === box.path)) {
      const key = id + '/' + subpath.split(/[\\/]/).filter(Boolean).join('/');
      folders.set(key, { box, subpath, files });
    }
    return files;
  }
  async function refreshFiles() {
    const targets = new Map(folders);
    for (const box of deskbox.listBoxes()) targets.set(box.id + '/', { box, subpath: '' });
    await Promise.all([...targets].map(async ([key, { box, subpath }]) => {
      try { await loadFiles(box.id, subpath); }
      catch { folders.delete(key); }
    }));
    syncFiles();
  }
  function changedBoxes(result) {
    for (const [key, { box }] of folders) {
      if (!deskbox.listBoxes().some(b => b.id === box.id && b.path === box.path)) folders.delete(key);
    }
    syncFiles();
    update('boxes', deskbox.listBoxes());
    return result;
  }

  async function route(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    if (!/^\/(?!\/)/.test(req.url) || req.url.includes('\\')) fail(400, 'Invalid path');
    const url = new URL(req.url, 'http://localhost');
    const { pathname: path, searchParams: query } = url;
    const { method } = req;
    const access = auth.authenticate(req, url);
    const isVideoLyricsRoute = path === '/api/media/video-lyrics' || path.startsWith('/api/media/video-lyrics/');
    const extOrigin = checkOrigin(req, network.hosts, tunnel.getHostname(), {
      allowExtension: access.local && isVideoLyricsRoute,
    });
    if (extOrigin) {
      res.setHeader('Access-Control-Allow-Origin', extOrigin);
      res.setHeader('Vary', 'Origin');
      if (method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        res.writeHead(204).end();
        return;
      }
    }
    if (method === 'POST' && path === '/api/auth/login') {
      const { token } = await readBody(req);
      if (!auth.verify(token) && !access.explicit) fail(401, 'Invalid pairing token');
      res.setHeader('Set-Cookie', auth.cookie());
      return json(res, { ok: true });
    }
    if (auth.verify(query.get('token'))) {
      res.setHeader('Set-Cookie', auth.cookie());
      if (method === 'GET' && path === '/') {
        query.delete('token');
        res.writeHead(303, { Location: '/' + url.search }).end();
        return;
      }
    }
    if (!path.startsWith('/api/') && !path.startsWith('/proxy/')) {
      return serveStatic(webRoot, path, req, res);
    }
    if (!access.allowed) fail(401, 'Pairing token required');
    if (req.url.startsWith('/proxy/')) {
      const proxy = /^\/proxy\/([a-zA-Z]+)(\/[^?]*)?(\?.*)?$/.exec(req.url);
      if (!proxy) fail(400, 'Invalid service');
      return remote.proxy(req, res, proxy[1], (proxy[2] || '/') + (proxy[3] || ''));
    }
    const reply = value => json(res, value);
    if (method === 'GET') {
      switch (path) {
        case '/api/updater/check':
          return reply(await updater.checkUpdate({
            force: query.get('force') === '1', clientVersion: query.get('clientVersion'),
          }));
        case '/api/updater/status': return reply(updater.getDownloadState());
        case '/api/updater/download': return updater.proxyAssetDownload(req, res, query.get('asset'));
        case '/api/health':
          return reply({ version: pkg.version, name: 'Undef', uptime: (Date.now() - started) / 1000,
            auth: { local: access.local, authenticated: access.allowed }, urls: urls(),
            tunnel: tunnel.status(), meshcentral: meshcentral.status() });
        case '/api/tunnel/status': return reply(tunnel.status());
        case '/api/sidecars/meshcentral/status': return reply(meshcentral.status());
        case '/api/auth/pairing':
          if (!access.local) fail(403, 'Pairing is local only');
          return reply(auth.pairing(urls()));
        case '/api/events':
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
          res.write('retry: 3000\n\nevent: metrics\ndata: ' + JSON.stringify(system.getMetrics()) +
            '\n\nevent: island_update\ndata: ' + JSON.stringify(island()) + '\n\n');
          clients.add(res);
          res.once('close', () => clients.delete(res));
          return;
        case '/api/media/now-playing': return reply(await media.nowPlaying());
        case '/api/media/video-lyrics': return reply(await videoLyrics.getState());
        case '/api/weather': return reply(await weather(Object.fromEntries(query)));
        case '/api/ai/usage/7d': return reply(await usage7d());
        case '/api/native/island/state': return reply(await nativeIsland.getState());
        case '/api/native/island/store': return reply(await nativeIsland.getStoreCatalog({ force: query.get('force') === '1' }));
        case '/api/native/deskbox/state': return reply(await nativeDeskbox.getState());
        case '/api/native/deskbox/desktop-icons': return reply(await nativeDeskbox.getDesktopIconsState());
        case '/api/widgets/island-feed':
          await refreshSessions(10000);
          return reply(islandFeed());
        case '/api/widgets/telemetry': {
          const [{ todayTokens, weekTokens, estimatedUsd }] = await Promise.all([usage7d(), refreshSessions(10000)]);
          const { ai, ...metrics } = widgetMetrics();
          return reply({ todayTokens, weekTokens, estimatedUsd, ...metrics, activeAi: ai.active, runningJobs: ai.runningJobs });
        }
        // Use a separate route. Older Hubs ignore unknown query parameters
        // and would otherwise return a full overview to the widget cache.
        case '/api/widgets/overview': {
          await refreshSessions(10000);
          const { ready, running } = tunnel.status();
          return reply({ ...island(db.counts(), true), tunnel: { ready, running } });
        }
        case '/api/overview':
          await Promise.all([refreshSessions(10000), refreshNativeBoxCount()]);
          return reply({ ...overview(), codexReady: await cliReady() });
        case '/api/ai/models':
          return reply({
            antigravity: await antigravity.listModels(),
            codex: [{ id: '', label: 'Codex 默认模型' }],
            connection: antigravity.connectionStatus(),
          });
        case '/api/ai/sessions': {
          const provider = query.get('provider') || 'all';
          const q = query.get('q') || '', limit = limitOf(query);
          const adapter = providers.get(provider);
          if (!adapter && provider !== 'all') fail(400, 'Unknown provider');
          let sessions;
          const includeSubagents = query.get('includeSubagents') === '1';
          const filters = { limit, q, includeSubagents };
          if (adapter) sessions = await adapter.listSessions(filters);
          else if (!includeSubagents && !q && limit <= 80) sessions = await refreshSessions();
          else sessions = combine(await Promise.all([...providers.values()].map(a => a.listSessions(filters))));
          const page = sessions.slice(0, limit);
          if (query.get('compact') === '1') {
            return reply({ sessions: page.map(({ id, provider, title, status, updatedAt }) =>
              ({ id, provider, title, status, updatedAt })) });
          }
          return reply({ sessions: page, hiddenSubagents: sessions.hiddenSubagents ?? 0, antigravity: antigravity.connectionStatus() });
        }
        case '/api/ai/jobs': return reply({ jobs: db.listJobs(limitOf(query)) });
        case '/api/system/metrics': return reply(system.getMetrics());
        case '/api/remote/sidecars': return reply({ sidecars: await remote.getSidecarStatus() });
        case '/api/remote/stream': return streamFrames(res, query);
        case '/api/remote/screenshot': {
          const image = await remote.captureScreenshot(imageOptions(query));
          res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': image.length });
          return res.end(image);
        }
        case '/api/deskbox/boxes': return reply({ boxes: deskbox.listBoxes() });
        case '/api/productivity/state': return reply(db.productivity());
        case '/api/productivity/clipboard': {
          if (query.get('pull') === '1') {
            const text = await deskbox.readWindowsClipboard();
            clipboard(db.saveClipboard({ text, source: 'windows' }));
          }
          return reply({ items: db.listClipboard(limitOf(query)) });
        }
        case '/api/search': {
          const q = query.get('q') || '', limit = limitOf(query);
          if (q.trim()) await Promise.all([refreshSessions(5000), refreshFiles()]);
          return reply({ results: db.search(q, limit) });
        }
        case '/api/island/summary': return reply(island(db.counts(), query.get('compact') === '1'));
        case '/api/state/desktop': return reply(db.getState('desktop'));
        case '/api/upstream/status': return reply(await upstream.getStatus({ refresh: query.get('refresh') === '1' }));
        case '/api/config': return reply(publicConfig());
      }
      const detail = /^\/api\/ai\/sessions\/(codex|antigravity)\/([^/]+)$/.exec(path);
      if (detail) {
        const session = await providers.get(detail[1]).getSession(decode(detail[2]),
          { includeSystem: query.get('includeSystem') === '1' });
        return reply(session || fail(404, 'Session not found'));
      }
      const job = /^\/api\/ai\/jobs\/([^/]+)$/.exec(path);
      if (job) return reply(db.getJob(job[1]) || fail(404, 'Job not found'));
      const files = /^\/api\/deskbox\/boxes\/([^/]+)\/files$/.exec(path);
      if (files) {
        const entries = await loadFiles(files[1], query.get('subpath') ?? '');
        syncFiles();
        return reply({ files: entries });
      }
    }

    if (method === 'POST' && path === '/api/updater/windows/download') {
      if (!access.local) fail(403, 'Windows update is local only');
      const { force } = await readBody(req);
      return reply(await updater.downloadWindowsInstaller({ force: force === true }));
    }
    const body = ['PUT', 'PATCH', 'POST'].includes(method) ? await readBody(req) : {};
    if (method === 'PATCH' && path === '/api/native/island/config') return reply(await nativeIsland.updateConfig(body));
    if (!access.local && !access.explicit && ['/api/native/deskbox/organize/apply',
      '/api/native/deskbox/organize/undo', '/api/native/deskbox/preset',
      '/api/native/deskbox/desktop-icons', '/api/ai/send-clipboard'].includes(path)) {
      fail(403, '远程操作文件或发送剪贴板需要显式配对令牌');
    }
    if (!access.local && (path === '/api/remote/exec' || (path === '/api/remote/action' && body.action === 'lock'))) {
      if (!access.explicit || body.confirm !== true) fail(403, 'Explicit pairing token and confirm: true required');
    }
    if (method === 'POST') {
      const cancel = /^\/api\/ai\/jobs\/([^/]+)\/cancel$/.exec(path);
      if (cancel) {
        const id = decode(cancel[1]);
        return reply(await (db.getJob(id)?.provider === 'antigravity' ? antigravity : codex).cancelJob(id));
      }
      switch (path) {
        case '/api/native/deskbox/organize/plan': return reply(await nativeDeskbox.planOrganize(body));
        case '/api/native/deskbox/organize/apply': return reply(await nativeDeskbox.applyOrganize(body));
        case '/api/native/deskbox/organize/undo': return reply(await nativeDeskbox.undoOrganize(body));
        case '/api/native/deskbox/preset': return reply(await nativeDeskbox.applyStylePreset(body));
        case '/api/native/deskbox/desktop-icons': return reply(await nativeDeskbox.setDesktopIconsVisible(body));
        case '/api/ai/send-clipboard': {
          const { provider = 'codex', cwd } = body;
          const adapter = providers.get(provider);
          if (!adapter) fail(400, 'Unknown provider');
          const prompt = await deskbox.readWindowsClipboard();
          if (!prompt?.trim()) fail(400, '剪贴板中没有文本');
          return reply(await adapter.sendMessage({ prompt, cwd }));
        }
        case '/api/media/control': return reply(await media.control(body));
        case '/api/media/video-lyrics/recognize':
          return reply(await videoLyrics.recognizeNow({ manual: true, durationMs: Number(body.durationMs) || 4500 }));
        case '/api/media/video-lyrics/context':
          if (!access.local) fail(403, 'Browser context is local only');
          return reply(await videoLyrics.ingestBrowserContext(body));
        case '/api/media/video-lyrics/select-song':
          return reply(await videoLyrics.selectSong(body));
        case '/api/media/video-lyrics/open-extension': {
          if (!access.local) fail(403, 'Local only');
          const candidates = [
            join(root, 'engines', 'browser-extension'),
            join(root, 'integrations', 'browser-extension'),
          ];
          const found = candidates.find(dir => existsSync(join(dir, 'manifest.json')));
          if (!found) fail(404, '未找到浏览器扩展目录');
          await deskbox.openInExplorer(found);
          return reply({ ok: true, path: found });
        }
        case '/api/media/video-lyrics/config':
          if (typeof body.desktopOverlay === 'boolean' && access.local) {
            try { saveConfig({ musicBrain: { desktopOverlay: body.desktopOverlay } }); } catch {}
          }
          return reply(videoLyrics.updateConfig(body));
        case '/api/media/video-lyrics/overlay':
          if (!access.local) fail(403, 'Desktop overlay control is local only');
          if (body.action === 'show' || body.action === 'hide') {
            try { saveConfig({ musicBrain: { desktopOverlay: body.action === 'show' } }); } catch {}
          }
          return reply(videoLyrics.controlOverlay(body));
        case '/api/media/video-lyrics/captions':
          return reply(await videoLyrics.controlCaptions(body.action));
        case '/api/media/video-lyrics/asr/install':
          if (!access.local) fail(403, 'ASR install is local only');
          return reply(await videoLyrics.installAsr());
        case '/api/media/video-lyrics/afp/install':
          if (!access.local) fail(403, 'AFP install is local only');
          return reply(await videoLyrics.installAfp());
        case '/api/auth/regenerate':
          if (!access.local) fail(403, 'Regeneration is local only');
          auth.regenerate();
          disconnect();
          return reply(auth.pairing(urls()));
        case '/api/ai/send': {
          const adapter = providers.get(body.provider);
          if (!adapter) fail(400, 'Unknown provider');
          return reply(await adapter.sendMessage(body));
        }
        case '/api/remote/exec': return reply(await remote.execCommand(body));
        case '/api/remote/input': return reply(await remote.sendInput(body));
        case '/api/tunnel/start':
          if (!access.local) fail(403, 'Tunnel control is local only');
          return reply(await tunnel.start());
        case '/api/tunnel/stop':
          if (!access.local) fail(403, 'Tunnel control is local only');
          return reply(tunnel.stop());
        case '/api/sidecars/meshcentral/start':
          if (!access.local) fail(403, 'Sidecar control is local only');
          return reply(await meshcentral.start());
        case '/api/sidecars/meshcentral/stop':
          if (!access.local) fail(403, 'Sidecar control is local only');
          return reply(meshcentral.stop());
        case '/api/remote/action': {
          const result = await remote.runAction(body);
          if (body.action === 'clipboard_push' || body.action === 'clipboard_pull') {
            clipboard(db.saveClipboard({ text: result.text, source: body.action === 'clipboard_push' ? 'web' : 'windows' }));
          }
          return reply(result);
        }
        case '/api/deskbox/boxes': return reply(changedBoxes(await deskbox.addBox(body)));
        case '/api/deskbox/open': return reply(await deskbox.openInExplorer(body.targetPath ?? body.path));
        case '/api/deskbox/new-file': {
          const { boxId, subpath = '', name, content, overwrite } = body;
          const file = await deskbox.createFile(boxId, subpath, name, content, { overwrite });
          await loadFiles(boxId, subpath);
          syncFiles();
          return reply(update('file', file));
        }
        case '/api/productivity/todos': return reply(update('todo', db.saveTodo(body)));
        case '/api/productivity/notes': return reply(update('note', db.saveNote(body)));
        case '/api/productivity/clipboard':
          if (body.push === true) await deskbox.writeWindowsClipboard(body.text);
          return reply(clipboard(db.saveClipboard(body)));
        case '/api/upstream/smoke-test': return reply(await upstream.runSmokeTests());
      }
    }
    if (method === 'PUT' && path === '/api/state/desktop') {
      return reply(update('desktop', db.setState('desktop', body)));
    }
    if (method === 'PUT' && path === '/api/media/video-lyrics/brain') {
      if (!access.local) fail(403, 'Music brain settings are local only');
      const patch = {};
      for (const key of ['enabled', 'desktopOverlay', 'provider', 'agyModel', 'geminiBaseUrl', 'geminiModel', 'openaiBaseUrl', 'openaiModel', 'acrHost', 'acrAccessKey']) {
        if (Object.hasOwn(body, key)) patch[key] = body[key];
      }
      // Preserve saved secrets when UI submits empty strings unless explicitly cleared via clear* flags
      for (const [key, clearKey] of [['geminiApiKey', 'clearGeminiApiKey'], ['openaiApiKey', 'clearOpenaiApiKey'], ['acrAccessSecret', 'clearAcrSecret']]) {
        if (body[clearKey] === true) patch[key] = '';
        else if (typeof body[key] === 'string' && body[key].trim()) patch[key] = body[key].trim();
      }
      const nextPub = saveConfig({ musicBrain: patch });
      if (typeof patch.desktopOverlay === 'boolean') {
        videoLyrics.updateConfig({ desktopOverlay: patch.desktopOverlay });
      }
      return reply({ ok: true, musicBrain: nextPub.musicBrain, brain: videoLyrics.brainStatus() });
    }
    if (method === 'PUT' && path === '/api/config') {
      if (!access.local && ['host', 'port', 'sidecars', 'antigravity', 'deskboxBoxes', 'musicBrain'].some(k => Object.hasOwn(body, k)))
        fail(403, 'Edit network, credential and folder settings on the local Hub');
      const result = saveConfig(body);
      if (body.deskboxBoxes) changedBoxes();
      lastRefresh = 0;
      return reply(update('config', result));
    }
    const annotations = /^\/api\/ai\/sessions\/antigravity\/([^/]+)$/.exec(path);
    if (method === 'PATCH' && annotations) {
      return reply(await antigravity.updateConversation({ conversationId: decode(annotations[1]), annotations: body.annotations }));
    }
    const box = /^\/api\/deskbox\/boxes\/([^/]+)$/.exec(path);
    if (method === 'DELETE' && box) return reply(changedBoxes(deskbox.removeBox(box[1])));
    const item = /^\/api\/productivity\/(todos|notes|clipboard)\/([^/]+)$/.exec(path);
    if (item) {
      const [, collection, id] = item;
      const kind = { todos: 'todo', notes: 'note', clipboard: 'clipboard' }[collection];
      if (method === 'DELETE') {
        const result = db.deleteItem(kind, id);
        return reply(kind === 'clipboard' ? clipboard(result) : update(kind, result));
      }
      if (method === 'PATCH') {
        if (kind === 'clipboard') return reply(clipboard(db.saveClipboard(body, id)));
        return reply(update(kind, kind === 'todo' ? db.saveTodo(body, id) : db.saveNote(body, id)));
      }
    }
    fail(404, 'API route not found');
  }

  const timers = [];
  function every(ms, callback) {
    timers.push(setInterval(callback, ms).unref());
  }
  function warm() {
    refreshSessions().catch(error => console.warn('Session refresh failed:', error.code ?? error.name));
  }
  server.on('upgrade', (req, socket, head) => {
    try {
      checkOrigin(req, network.hosts, tunnel.getHostname());
      const url = new URL(req.url, 'http://localhost');
      const access = auth.authenticate(req, url);
      if (!access.allowed) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
      const proxy = /^\/proxy\/([a-zA-Z]+)(\/[^?]*)?(\?.*)?$/.exec(req.url);
      if (!proxy) { socket.destroy(); return; }
      remote.proxyUpgrade(req, socket, head, proxy[1], (proxy[2] || '/') + (proxy[3] || ''));
    } catch {
      socket.destroy();
    }
  });

  server.once('listening', () => {
    if (background) {
      warm();
      every(15000, warm);
      every(60000, () => { network = localNetwork(); });
      // Pre-warm offline SenseVoiceSmall ONNX model asynchronously so first concert video locks with 0s cold-start lag
      setTimeout(() => { try { videoLyrics.warmup?.(); } catch {} }, 2500).unref();
      if (config.autoStartMeshCentral) {
        meshcentral.start()
          .then(st => {
            if (st.ready && !config.sidecars.meshCentralUrl) saveConfig({ sidecars: { meshCentralUrl: st.url } });
            console.log('MeshCentral sidecar:', st.ready ? st.url : (st.error || 'initializing'));
          })
          .catch(err => console.warn('MeshCentral autostart skipped:', err.message));
      }
      if (config.autoStartTunnel) {
        tunnel.start({ auto: true })
          .then(st => console.log('Cloudflare HTTPS Tunnel ready:', st.publicUrl))
          .catch(err => console.warn('Tunnel autostart retrying in 20s:', err.message));
      }
    }
    every(15000, () => broadcast(': heartbeat\n\n'));
    every(2000, () => {
      if (clients.size) {
        emit('metrics', system.getMetrics());
        emit('island_update', island());
      }
    });
  });
  const close = server.close.bind(server);
  server.close = callback => {
    disconnect();
    remote.close();
    return close(callback);
  };
  server.once('close', () => {
    closed = true;
    for (const timer of timers) clearInterval(timer);
    tunnel.close();
    meshcentral.close();
    system.close();
    codex.close();
    antigravity.close();
    videoLyrics.close();
    feedDb?.close();
    db.close();
  });
  server.hub = { config, db, auth, codex, antigravity, deskbox, nativeIsland, nativeDeskbox,
    system, remote, upstream, tunnel, meshcentral, videoLyrics };
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = createServer();
  const { port, host } = server.hub.config;
  server.once('error', error => {
    console.error('Undef 工作台启动失败:', error.message);
    server.close();
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    console.log('Undef Workbench ' + pkg.version + ' listening on ' + host + ':' + server.address().port);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
}

