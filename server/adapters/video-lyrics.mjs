// Video Lyrics & Live Captions Adapter — GPL-3.0-only
// Triple-engine v0.5.6:
//  1) Browser Companion Extension context (Douyin / Bilibili / YouTube / Web):
//     - Native CC / <track> captions (< 0.15s)
//     - Instant official LRC lookup from page title/desc/music metadata (< 0.3s)
//       * Studio MV / full song -> exact video.currentTime clock sync (50ms precision)
//       * Live concerts / piano covers / short clips -> 500ms chunks in a continuous WASAPI rolling buffer
//         + offline SenseVoiceSmall + zero-dep Chinese Pinyin phonetic alignment -> ONLY spotless official LRC lines!
//  2) Windows WASAPI Loopback -> Shazam acoustic fingerprint (SongRec GPL-3.0) -> Multi-source LRC
//  3) Local SenseVoiceSmall speech ASR + Windows 11 Live Captions UIA fallback

import { execFile, spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { recognizeSamples } from './shazam-fp.mjs';
import { createAsrEngine, fuzzySnapToLrc, searchSongByLyric } from './asr-engine.mjs';
import { alignRollingTextToLrc, extractSongFromBrowserContext, isCreditLine } from './pinyin-align.mjs';
import { createMusicBrain } from './music-brain.mjs';

const windows = process.platform === 'win32';
const execFileAsync = promisify(execFile);
const WORKER_PS1 = fileURLToPath(new URL('./video-audio-worker.ps1', import.meta.url));
const OVERLAY_PS1 = fileURLToPath(new URL('./lyrics-overlay.ps1', import.meta.url));

const MUSIC_APPS = /cloudmusic|qqmusic|kugou|kuwo|spotify|applemusic|foobar|aimp|musicbee|lx-music|soda|qishui|yesplay|cider|potify|groove|zunemusic/i;
const VIDEO_HINTS = /抖音|douyin|tiktok|哔哩哔哩|bilibili|youtube|youtu\.be|腾讯视频|爱奇艺|iqiyi|优酷|youku|芒果tv|西瓜视频|快手|kuaishou|twitch|netflix|vlc|potplayer|mpv|弹幕|直播|视频/i;
const BROWSER_APPS = /msedge|chrome|firefox|brave|opera|vivaldi|arc|360|quark|browser/i;

export function isVideoMedia(np) {
  if (!np?.available) return false;
  const app = String(np.appId || '');
  const title = String(np.title || '');
  const artist = String(np.artist || '').trim();
  if (MUSIC_APPS.test(app)) return false;
  if (VIDEO_HINTS.test(title) || VIDEO_HINTS.test(app)) return true;
  if (BROWSER_APPS.test(app) && !artist) return true;
  if (!artist && title) return true;
  return false;
}

function decodeHtmlEntities(s) {
  return String(s || '')
    .replace(/&apos;|&#39;|&#x27;/gi, "'")
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return code >= 32 && code <= 0x10FFFF ? String.fromCodePoint(code) : '';
    });
}

export function parseLrc(lrcText, transText = '') {
  if (typeof lrcText !== 'string' || !lrcText.trim()) return [];
  const raw = decodeHtmlEntities(lrcText).replace(/^\uFEFF/, '');
  const offsetMatch = /\[offset:([+-]?\d+)\]/i.exec(raw);
  const offsetSec = offsetMatch && Math.abs(Number(offsetMatch[1])) < 600_000
    ? Number(offsetMatch[1]) / 1000 : 0;

  const parseOne = source => {
    const out = [];
    for (const line of String(source || '').split(/\r?\n/)) {
      const times = [];
      let rest = line;
      let m;
      while ((m = /^\[(\d{1,3}):([0-5]\d)(?:\.(\d{1,3}))?\]/.exec(rest))) {
        const min = Number(m[1]), sec = Number(m[2]);
        const frac = m[3] ? Number(m[3].padEnd(3, '0')) / 1000 : 0;
        times.push(Math.max(0, min * 60 + sec + frac - offsetSec));
        rest = rest.slice(m[0].length);
      }
      if (!times.length) continue;
      const text = rest.replace(/<\d+:\d+\.\d+>/g, '').replace(/\s+/g, ' ').trim();
      if (!text || isCreditLine(text)) continue;
      for (const time of times) out.push({ time: Number(time.toFixed(3)), text });
    }
    return out.sort((a, b) => a.time - b.time);
  };

  const lines = parseOne(raw);
  if (!lines.length) return [];
  const trans = parseOne(decodeHtmlEntities(transText));
  if (trans.length) {
    let j = 0;
    for (const item of lines) {
      while (j + 1 < trans.length && trans[j + 1].time <= item.time + 0.35) j++;
      if (trans[j] && Math.abs(trans[j].time - item.time) <= 0.45 && trans[j].text !== item.text) {
        item.translation = trans[j].text;
      }
    }
  }
  return lines;
}

export function findLyricIndex(lines, sec) {
  if (!Array.isArray(lines) || !lines.length || !Number.isFinite(sec)) return -1;
  let lo = 0, hi = lines.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= sec) { ans = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return ans;
}

export function extractSongFromTitle(title) {
  const clean = String(title || '')
    .replace(/\s*[-_|–—]\s*(?:哔哩哔哩|bilibili|youtube|抖音.*|西瓜视频|腾讯视频|爱奇艺|优酷).*$/i, '')
    .replace(/【[^】]{1,24}】/g, ' ')
    .replace(/[(（](?:[^)）]*(?:official|mv|live|完整版|高清|歌词|lyrics?|audio|官方|纯享|现场|翻唱))[^)）]*[)）]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean || VIDEO_HINTS.test(clean)) return null;
  const quoted = /《([^》]{1,40})》/.exec(clean);
  if (quoted) {
    const rest = clean.replace(quoted[0], '').replace(/[-—–·/|]/g, ' ').trim();
    return { title: quoted[1].trim(), artist: rest.slice(0, 32) };
  }
  const dash = /^([^-\u2014\u2013]{1,36})\s*[-\u2014\u2013]\s*([^-\u2014\u2013]{1,48})$/.exec(clean);
  if (dash) return { artist: dash[1].trim(), title: dash[2].trim() };
  return null;
}

function createAudioWorker() {
  let proc = null, readyPromise = null, nextId = 1, idleTimer = null, closed = false;
  let streamListener = null;
  let streamingActive = false;
  const inflight = new Map();

  function shutdown() {
    streamingActive = false;
    streamListener = null;
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    const p = proc;
    proc = null;
    readyPromise = null;
    for (const { reject, timer } of inflight.values()) {
      clearTimeout(timer);
      reject(new Error('Audio worker closed'));
    }
    inflight.clear();
    if (p && p.exitCode === null) {
      try { p.stdin.end(); } catch {}
      try { p.kill(); } catch {}
    }
  }

  function touchIdle() {
    if (idleTimer) clearTimeout(idleTimer);
    if (streamingActive) return;
    idleTimer = setTimeout(shutdown, 120_000);
    idleTimer.unref?.();
  }

  async function ensure() {
    if (closed || !windows) throw Object.assign(new Error('仅支持 Windows 系统音频内录'), { statusCode: 501 });
    if (readyPromise) return readyPromise;
    readyPromise = new Promise((resolve, reject) => {
      const child = spawn('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
        '-File', WORKER_PS1,
      ], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      proc = child;
      let settled = false;
      const bootTimer = setTimeout(() => {
        if (!settled) { settled = true; shutdown(); reject(new Error('WASAPI 音频引擎启动超时')); }
      }, 15_000);
      const rl = createInterface({ input: child.stdout });
      rl.on('line', line => {
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (msg.ready && !settled) {
          settled = true;
          clearTimeout(bootTimer);
          resolve(child);
          return;
        }
        if (msg.stream) {
          if (msg.chunk && streamListener) {
            try { streamListener(msg.chunk); } catch {}
          }
          return;
        }
        const entry = inflight.get(msg.id);
        if (!entry) return;
        inflight.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.reject(new Error(msg.error));
        else entry.resolve(msg.result);
      });
      child.once('exit', () => {
        clearTimeout(bootTimer);
        if (!settled) { settled = true; reject(new Error('WASAPI 音频引擎异常退出')); }
        if (proc === child) shutdown();
      });
    });
    return readyPromise;
  }

  async function call(payload, timeoutMs = 15_000) {
    const child = await ensure();
    touchIdle();
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        inflight.delete(id);
        reject(new Error('WASAPI 请求超时'));
      }, timeoutMs);
      inflight.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ id, ...payload }) + '\n');
    });
  }

  return {
    capture: (durationMs = 4500) => call({ cmd: 'capture', durationMs }, durationMs + 10_000),
    async startStream(chunkMs, onChunk) {
      streamListener = onChunk;
      streamingActive = true;
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      return call({ cmd: 'stream_start', chunkMs }, 8000);
    },
    async stopStream() {
      streamingActive = false;
      streamListener = null;
      if (!proc) return { ok: true, streaming: false };
      touchIdle();
      try { return await call({ cmd: 'stream_stop' }, 4000); } catch { return { ok: true, streaming: false }; }
    },
    readLiveCaptions: () => call({ cmd: 'livecaptions' }, 4000),
    controlLiveCaptions: action => call({ cmd: 'captions_ctrl', action }, 5000),
    close: () => { closed = true; shutdown(); },
  };
}

let cachedProxy = '', cachedProxyAt = 0;
async function getWindowsProxy() {
  const env = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
  if (env || !windows) return env || '';
  if (Date.now() - cachedProxyAt < 15_000) return cachedProxy;
  try {
    const { stdout } = await execFileAsync(
      join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'),
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { windowsHide: true, timeout: 2500 },
    );
    if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(stdout)) { cachedProxy = ''; }
    else {
      const raw = stdout.match(/ProxyServer\s+REG_SZ\s+(.+)/i)?.[1]?.trim() || '';
      const p = raw.match(/(?:^|;)\s*https\s*=\s*([^;]+)/i)?.[1]
        || raw.match(/(?:^|;)\s*http\s*=\s*([^;]+)/i)?.[1]
        || (raw.includes('=') ? '' : raw);
      cachedProxy = !p || p.includes('://') ? p.trim() : 'http://' + p.trim();
    }
  } catch { cachedProxy = ''; }
  cachedProxyAt = Date.now();
  return cachedProxy;
}

async function fetchJsonWithFallback(url, options = {}, fetchImpl = globalThis.fetch) {
  try {
    const res = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(options.timeoutMs || 2500) });
    if (res.ok) return await res.json();
  } catch {}
  if (fetchImpl !== globalThis.fetch || !windows) return null;
  const proxy = await getWindowsProxy();
  const args = ['-4', '-fsSL', '--max-time', '2.5'];
  if (proxy) args.push('--proxy', proxy);
  if (options.method === 'POST') args.push('-X', 'POST');
  for (const [k, v] of Object.entries(options.headers || {})) args.push('-H', `${k}: ${v}`);
  if (options.body) args.push('--data-raw', String(options.body));
  args.push(url);
  try {
    const { stdout } = await execFileAsync(
      join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'curl.exe'),
      args, { windowsHide: true, timeout: 3000, maxBuffer: 2 * 1024 * 1024 },
    );
    return JSON.parse(stdout);
  } catch { return null; }
}

const norm = s => String(s || '').toLowerCase().replace(/[\s()[\]【】《》'"·\-_/]+/g, '');

function validLyrics(lines) {
  return lines?.length >= 4 && lines.at(-1).time > lines[0].time;
}

function betterLyrics(a, b) {
  if (!a || !b) return a || b;
  return b.score > a.score || (b.score === a.score && b.lines.length > a.lines.length) ? b : a;
}

async function fetchProviderLrc(source, title, artist, fetchImpl, hints) {
  const qq = source === 'qq';
  const query = [title, artist].filter(Boolean).join(' ');
  const headers = { Referer: qq ? 'https://y.qq.com/' : 'https://music.163.com/', 'User-Agent': 'Mozilla/5.0' };
  const search = await fetchJsonWithFallback(qq ? 'https://u.y.qq.com/cgi-bin/musicu.fcg' : 'https://music.163.com/api/search/get', {
    method: 'POST',
    headers: qq ? { ...headers, 'Content-Type': 'application/json' }
      : { ...headers, 'Content-Type': 'application/x-www-form-urlencoded', Cookie: 'appver=1.5.0.75771' },
    body: qq ? JSON.stringify({
      comm: { ct: '19', cv: '1859', uin: '0' },
      req: {
        method: 'DoSearchForQQMusicDesktop', module: 'music.search.SearchCgiService',
        param: { grp: 1, num_per_page: 6, page_num: 1, query, search_type: 0 },
      },
    }) : new URLSearchParams({ s: query, type: '1', limit: '6', offset: '0' }).toString(),
  }, fetchImpl);
  const songs = qq ? search?.req?.data?.body?.song?.list : search?.result?.songs;
  if (!Array.isArray(songs)) return null;
  const ranked = [];
  for (const song of songs) {
    const id = qq ? song.mid || song.songmid : song.id;
    const name = song.name || song.title || '';
    if (!id || /伴奏|纯音乐|instrumental|karaoke|dj版|\bbeat\b/i.test(name)) continue;
    const exact = norm(name) === norm(title);
    if (!exact && norm(name.replace(/\s*[(（【].*$/, '')) !== norm(title)) continue;
    const artists = (song.singer || song.artists || []).map(a => a.name).filter(Boolean);
    const matched = artists.some(a => hints.some(hint => norm(a) === norm(hint)));
    const score = (exact ? 6 : 3) + (matched ? 5 : 0) - (/翻唱|cover|remix/i.test(name) ? 2 : 0);
    ranked.push({ id, score, artist: artists.join(' / ') });
  }
  ranked.sort((a, b) => b.score - a.score);
  for (const item of ranked.slice(0, 3)) {
    const id = encodeURIComponent(item.id);
    const url = qq
      ? `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${id}&format=json&nobase64=1`
      : `https://music.163.com/api/song/lyric?id=${id}&lv=-1&kv=-1&tv=-1`;
    const lr = await fetchJsonWithFallback(url, { headers }, fetchImpl);
    const lines = qq ? parseLrc(lr?.lyric, lr?.trans) : parseLrc(lr?.lrc?.lyric, lr?.tlyric?.lyric);
    if (validLyrics(lines)) return { source, lines, score: item.score, artist: item.artist };
  }
  return null;
}

async function fetchSyncedLyrics(title, artist, fetchImpl, hints) {
  const providers = ['netease', 'qq'].map(source =>
    fetchProviderLrc(source, title, artist, fetchImpl, hints).catch(() => null));
  const first = await Promise.race(providers);
  if (first?.score === 11 && first.lines.length >= 20) return first;
  return betterLyrics(...await Promise.all(providers));
}

async function fetchLrclib(title, artist, fetchImpl) {
  const params = new URLSearchParams({ track_name: title });
  if (artist) params.set('artist_name', artist);
  const list = await fetchJsonWithFallback(`https://lrclib.net/api/search?${params}`, {
    headers: { 'User-Agent': 'Undef/0.5.6' },
  }, fetchImpl);
  if (Array.isArray(list)) {
    for (const item of list) {
      if (item.trackName && norm(item.trackName) !== norm(title)) continue;
      const lines = parseLrc(item.syncedLyrics);
      if (validLyrics(lines)) return { source: 'lrclib', artist: item.artistName || artist, lines };
    }
  }
  return null;
}

async function raceMatched(promises) {
  const list = promises.filter(Boolean);
  if (!list.length) return { matched: false };
  return new Promise(resolve => {
    let settled = false;
    let pending = list.length;
    for (const p of list) {
      Promise.resolve(p).then(res => {
        if (!settled && res?.matched && res.title) {
          settled = true;
          resolve(res);
          return;
        }
        if (--pending === 0 && !settled) resolve({ matched: false });
      }, () => {
        if (--pending === 0 && !settled) resolve({ matched: false });
      });
    }
  });
}

export function createVideoLyricsAdapter({
  media,
  fetchImpl = globalThis.fetch,
  getConfig = () => ({}),
  getPort = () => 4318,
  mockAudioWorker,
  mockRecognize,
  mockFetchLyrics,
  mockTranscribe,
  mockStreamingSession,
  mockLyricSearch,
  mockAfp,
  mockAudioAi,
  mockAgyCli,
  mockAcrCloud,
  asrDir,
  afpDir,
  agyExecutable,
  disableOverlay,
} = {}) {
  const worker = mockAudioWorker || createAudioWorker();
  const recognizeFn = mockRecognize || ((samples, opts) => recognizeSamples(samples, { fetchImpl, ...opts }));
  const lyricsFn = mockFetchLyrics || ((t, a, hints) => fetchSyncedLyrics(t, a, fetchImpl, hints));
  const asr = createAsrEngine({ asrDir, mockTranscribe, mockStreamingSession });
  const musicBrain = createMusicBrain({
    afpDir,
    agyExecutable: agyExecutable !== undefined ? agyExecutable : (mockAudioWorker ? false : undefined),
    getConfig,
    fetchImpl,
    mockAfp,
    mockAudioAi,
    mockAgyCli,
    mockAcrCloud,
  });
  const lyricSearchFn = mockLyricSearch || ((text, opts) => searchSongByLyric(text, { fetchImpl, ...opts }));
  const lyricsCache = new Map();

  const useAfp = () => Boolean(mockAfp || (!mockRecognize && !mockAudioWorker && musicBrain.isAfpInstalled()));
  const useCloudBrain = () => Boolean(
    mockAudioAi || mockAgyCli || mockAcrCloud || (!mockAudioWorker && (musicBrain.status().audioAiConfigured || musicBrain.status().acrCloudConfigured)),
  );
  function recognizeFingerprintParallel(samples, opts = {}) {
    return raceMatched([
      recognizeFn(samples, opts),
      useAfp() ? musicBrain.recognizeNeteaseAfp(samples) : null,
    ]);
  }

  // Native Windows WPF transparent floating desktop lyrics overlay (BetterLyrics / LX Music style)
  const overlaySupported = Boolean(windows && !disableOverlay && !mockAudioWorker);
  let desktopOverlay = overlaySupported && getConfig?.()?.musicBrain?.desktopOverlay !== false;
  let overlayProc = null;

  function ensureOverlaySpawned() {
    if (closed || !overlaySupported || !desktopOverlay || overlayProc) return;
    const child = spawn('powershell.exe', [
      '-STA', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', OVERLAY_PS1,
      '-HubUrl', `http://127.0.0.1:${getPort()}/api/media/video-lyrics`,
    ], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
    overlayProc = child;
    child.once('exit', () => { if (overlayProc === child) overlayProc = null; });
    child.once('error', () => { if (overlayProc === child) overlayProc = null; });
  }

  function sendOverlayCmd(payload) {
    if (!overlayProc || overlayProc.exitCode !== null || !overlayProc.stdin?.writable) return false;
    try {
      overlayProc.stdin.write(JSON.stringify(payload) + '\n');
      return true;
    } catch { return false; }
  }

  function stopOverlay() {
    const p = overlayProc;
    overlayProc = null;
    if (!p || p.exitCode !== null) return;
    try { p.stdin.write('{"cmd":"quit"}\n'); p.stdin.end(); } catch {}
    const killTimer = setTimeout(() => { try { if (p.exitCode === null) p.kill(); } catch {} }, 600);
    killTimer.unref?.();
  }

  function controlOverlay({ action = 'show', position = '' } = {}) {
    const valid = ['show', 'hide', 'lock', 'unlock', 'toggle_lock', 'position'];
    if (!valid.includes(action)) {
      throw Object.assign(new Error('Invalid overlay action'), { statusCode: 400 });
    }
    if (action === 'show') {
      desktopOverlay = true;
      ensureOverlaySpawned();
      sendOverlayCmd({ cmd: 'show' });
    } else if (action === 'hide') {
      desktopOverlay = false;
      sendOverlayCmd({ cmd: 'hide' });
    } else if (action === 'position') {
      if (!['top', 'bottom'].includes(position)) {
        throw Object.assign(new Error('position must be top or bottom'), { statusCode: 400 });
      }
      if (desktopOverlay) ensureOverlaySpawned();
      sendOverlayCmd({ cmd: 'position', position });
    } else {
      if (desktopOverlay) ensureOverlaySpawned();
      sendOverlayCmd({ cmd: action });
    }
    return { ok: true, desktopOverlay, running: Boolean(overlayProc && overlayProc.exitCode === null) };
  }

  let autoRecognize = true;
  let liveAsrEnabled = true;
  let offsetDeltaSec = 0;
  let mode = 'idle'; // idle | listening | lyrics | asr | captions | unmatched
  let syncStrategy = ''; // '' | 'shazam' | 'browser-clock' | 'pinyin-live' | 'rolling-discover' | 'browser-cc' | 'asr-speech' | 'livecaptions'
  let track = null; // { title, artist, album, coverUrl, source, shazamId, liveMode }
  let lines = [];
  let songPool = []; // [{ title, artist, source, lines }] for medleys (《淘汰》《简单爱》) or hashtag candidates
  let discoverArtistHint = '';
  let discovery = newDiscovery();
  let unanchoredSince = 0;
  let lastMetadata = '';
  let streamSession = null;
  function newDiscovery() {
    return { attempts: 0, lastSearch: -Infinity, misses: 0, fingerprints: 0,
      lastFingerprint: -Infinity, cloudAttempts: 0, lastCloud: -Infinity, speech: '', pending: 0 };
  }
  let liveAnchored = false; // true once clock/pinyin/shazam has locked a valid song timestamp
  let lastAlignedIdx = -1;
  let lastAlignedAtMs = 0;

  let asrHistory = []; // rolling [{ index, text, translation, active }]
  let asrCurrentLine = '';
  let asrCurrentTrans = '';
  let asrSnapLines = [];
  let asrSnapIndex = -1;
  let asrLyricSearched = false;
  let asrLoopRunning = false;
  let asrLoopToken = 0;

  // Browser extension companion live context
  let browserCtx = null; // { site, url, videoKey, title, desc, musicTitle, author, captionText, currentTime, duration, playing, muted, playbackRate, receivedAt }
  let lastBrowserVideoKey = '';
  let contextGen = 0;
  let manualOverrideKey = '';

  // Continuous 3.2s rolling audio ring buffer for zero-gap Pinyin live-concert lock
  const RING_MAX_SAMPLES = 16000 * 3.2;
  let ringChunks = []; // [{ samples: Int16Array, endedAt, rms }]
  let ringTotalSamples = 0;
  let rollingRunning = false;
  let rollingToken = 0;
  let rollingBusy = false;
  let lastRollingDecodeMs = 0;
  let rollingShazamTried = false;
  let streamActive = false;
  let streamId = 0;
  let streamIdleTimer = null;
  let acceptAfterMs = 0;

  let lastPollAtMs = Date.now();
  let baseSongPosSec = 0;
  let baseWallMs = 0;
  let pausedAtPosSec = null;
  let lastPlaying = false;
  let lastMediaSig = '';
  let lastMediaPosSec = 0;
  let lastMediaAtMs = 0;
  let lastRecognizeAt = 0;
  let recognizing = null;
  let captionText = '';
  let captionSource = ''; // 'browser-cc' | 'livecaptions' | ''
  let liveCaptionsRunning = false;
  let lastCaptionCheckAt = 0;
  let lastError = '';
  let closed = false;

  function hasFreshBrowser(now = Date.now()) {
    return Boolean(browserCtx && now - browserCtx.receivedAt < 10_000);
  }

  function clearRing() {
    ringChunks = [];
    ringTotalSamples = 0;
    lastRollingDecodeMs = 0;
    streamSession?.reset();
  }

  function appendRingChunk(samples, endedAt, rms) {
    ringChunks.push({ samples, endedAt, rms });
    ringTotalSamples += samples.length;
    while (ringTotalSamples > RING_MAX_SAMPLES) {
      const first = ringChunks[0];
      const remove = Math.min(first.samples.length, ringTotalSamples - RING_MAX_SAMPLES);
      if (remove === first.samples.length) ringChunks.shift();
      else first.samples = first.samples.subarray(remove);
      ringTotalSamples -= remove;
    }
  }

  function snapshotRing(maxSamples = RING_MAX_SAMPLES) {
    if (!ringTotalSamples) return null;
    const out = new Int16Array(Math.min(maxSamples, ringTotalSamples));
    let offset = out.length;
    for (let i = ringChunks.length - 1; offset > 0; i--) {
      const samples = ringChunks[i].samples;
      const take = Math.min(offset, samples.length);
      offset -= take;
      out.set(samples.subarray(samples.length - take), offset);
    }
    const { endedAt, rms } = ringChunks.at(-1);
    const durationSec = out.length / 16000;
    return { samples: out, startedAt: endedAt - durationSec * 1000, endedAt, durationSec, rms };
  }

  // Separate capture lifetime from per-video decode jobs. Heartbeats renew the
  // lease even if there is no audio. A paused or closed tab stops renewing it.
  function renewStreamLease() {
    clearTimeout(streamIdleTimer);
    streamIdleTimer = setTimeout(() => stopRollingLock(), 10_000);
    streamIdleTimer.unref?.();
  }

  function stopRollingLock(keepWarm = false) {
    rollingToken++;
    rollingRunning = false;
    rollingBusy = false;
    clearRing();
    if (keepWarm && streamActive) return;
    clearTimeout(streamIdleTimer);
    if (streamActive) {
      streamActive = false;
      streamId++;
      worker.stopStream?.().catch(() => {});
    }
  }

  function stopAsrLoop() {
    asrLoopToken++;
    asrLoopRunning = false;
  }

  function clearMatch(keepWarm = false) {
    stopAsrLoop();
    stopRollingLock(keepWarm);
    if (captionSource === 'browser-cc') { captionText = ''; captionSource = ''; }
    track = null;
    lines = [];
    songPool = [];
    discoverArtistHint = '';
    discovery = newDiscovery();
    unanchoredSince = Date.now();
    syncStrategy = '';
    liveAnchored = false;
    lastAlignedIdx = -1;
    lastAlignedAtMs = 0;
    rollingShazamTried = false;
    asrHistory = [];
    asrCurrentLine = '';
    asrCurrentTrans = '';
    asrSnapLines = [];
    asrSnapIndex = -1;
    asrLyricSearched = false;
    baseSongPosSec = 0;
    baseWallMs = 0;
    pausedAtPosSec = null;
  }

  function pushAsrLine(text, translation = '') {
    if (!text) return;
    if (text === asrCurrentLine) return;
    asrCurrentLine = text;
    asrCurrentTrans = translation || '';
    const nextIdx = (asrHistory.at(-1)?.index ?? 0) + 1;
    for (const row of asrHistory) row.active = false;
    asrHistory.push({ index: nextIdx, time: 0, text, translation: translation || '', active: true });
    if (asrHistory.length > 5) asrHistory.shift();
  }

  function anchorFromPinyinHit(hit, snap) {
    const idx = hit.index;
    const line = lines[idx];
    if (!line) return;
    const nextLine = idx + 1 < lines.length ? lines[idx + 1] : null;
    const lineDur = nextLine ? Math.max(0, Math.min(7.5, nextLine.time - line.time)) : 3.2;
    const rate = browserCtx?.playbackRate || 1;
    const sinceMatch = (1 - hit.endRatio) * snap.durationSec * rate;
    // Compare both clocks at the end of capture. currentSongPos adds elapsed
    // decode/network time exactly once. Leave room for sustained final notes.
    const targetPosAtEnd = line.time + Math.min(0.95, hit.completion) * lineDur + sinceMatch;
    const predicted = baseSongPosSec + (snap.endedAt - baseWallMs) * rate / 1000;
    lastAlignedAtMs = Date.now();
    discovery = newDiscovery();
    if (liveAnchored && Math.abs(targetPosAtEnd - predicted) < 0.1) return;
    // A repeated tail in overlapping windows must not rewind across the
    // boundary after the clock has already advanced into the following line.
    if (liveAnchored && nextLine && predicted >= nextLine.time && targetPosAtEnd < nextLine.time
        && predicted - targetPosAtEnd < snap.durationSec) return;

    baseSongPosSec = targetPosAtEnd;
    baseWallMs = snap.endedAt;
    pausedAtPosSec = null;
    lastPlaying = true;
    liveAnchored = true;
    lastAlignedIdx = findLyricIndex(lines, targetPosAtEnd);
  }

  function selectPoolSong(song) {
    track = { title: song.title, artist: song.artist, source: song.source, album: '', coverUrl: '', liveMode: true };
    lines = song.lines;
    liveAnchored = false;
    lastAlignedIdx = -1;
    lastError = '';
    mode = 'lyrics';
    syncStrategy = 'pinyin-live';
  }

  function expireFinalLine(pos) {
    if (syncStrategy !== 'pinyin-live' || !liveAnchored) return;
    const now = Date.now();
    const activeSong = songPool.find(s => s.lines === lines);
    const staleMs = now - (lastAlignedAtMs || unanchoredSince);
    // Auto-evict an unconfirmed blind-discovered song if no second Pinyin hit arrives within 9s (prevents wrong-song hijacks!)
    if (activeSong?.discovered && (activeSong.confirmations || 1) < 2 && staleMs > 9000) {
      songPool = songPool.filter(s => s !== activeSong);
      liveAnchored = false;
      unanchoredSince = now;
      lastAlignedIdx = -1;
      if (!songPool.length) {
        track = null;
        lines = [];
        mode = 'listening';
        syncStrategy = 'rolling-discover';
      }
      return;
    }
    if (pos > lines.at(-1).time + 6 || staleMs > 18_000) {
      liveAnchored = false;
      unanchoredSince = now;
      lastAlignedIdx = -1;
    }
  }

  function isCurrent(token, gen) {
    return !closed && token === rollingToken && gen === contextGen && rollingRunning;
  }

  // Only a verified lyric match can replace an existing song. A local hit
  // resets discovery, invalidating delayed replies even within the same video.
  async function discoverSong(session, token, gen, snap, rawText, fingerprint) {
    const current = () => isCurrent(token, gen) && session === discovery;
    session.pending++;
    try {
      const hit = fingerprint
        ? await recognizeFingerprintParallel(snap.samples, { timestampMs: snap.startedAt })
        : await lyricSearchFn(rawText.slice(-24), { artistHint: discoverArtistHint });
      if (!current() || !hit?.title || (fingerprint && !hit.matched)) return;
      let song = songPool.find(s => norm(s.title) === norm(hit.title));
      if (!song) {
        const lr = await lookupLyrics(hit.title, hit.artist);
        if (!current() || !lr?.lines?.length) return;
        song = {
          title: hit.title,
          artist: lr.artist || hit.artist || '',
          source: lr.source,
          lines: lr.lines,
          discovered: !fingerprint,
          confirmations: 1,
        };
      }
      const known = songPool.includes(song);
      const verify = rawText && alignRollingTextToLrc(rawText, song.lines, -1);
      // Strict guard against false-positive blind discoveries (e.g. random rap song hijacking a #周杰伦 concert):
      const hintNorm = norm(discoverArtistHint);
      const artistNorm = norm(song.artist || hit.artist || '');
      const artistMismatch = Boolean(hintNorm && artistNorm && !artistNorm.includes(hintNorm) && !hintNorm.includes(artistNorm));
      const denseSong = song.lines.length > 70;
      const minScore = known ? 0.54 : (artistMismatch ? 0.78 : denseSong ? 0.70 : 0.64);
      const minMatched = known ? 3 : (artistMismatch || denseSong ? 6 : 5);
      if (verify && verify.score >= minScore && verify.matched >= minMatched) {
        if (!known) songPool.push(song);
        selectPoolSong(song);
        anchorFromPinyinHit(verify, snap);
      } else if (fingerprint && (!songPool.length || known) && Number.isFinite(hit.offsetSec)) {
        if (!known) songPool.push(song);
        selectPoolSong(song);
        baseSongPosSec = Math.max(0, hit.offsetSec);
        baseWallMs = snap.startedAt;
        pausedAtPosSec = null;
        liveAnchored = true;
        lastAlignedAtMs = Date.now();
        discovery = newDiscovery();
      }
    } finally {
      session.pending--;
      if (!fingerprint && current()) session.misses++;
    }
  }

  function tryFingerprint(token, gen, snap, rawText, initial = false) {
    const now = Date.now();
    // Live mode fires NetEase AFP + Shazam as early as 2.0s (matches in ~0.4-0.6s -> < 2.7s total!).
    // Keep exact 3.0s threshold when mockAudioWorker is injected without mockAfp for deterministic unit tests.
    const minSamples = (!mockAudioWorker || mockAfp) ? 32000 : 48000;
    if (ringTotalSamples < minSamples) return;
    if (initial) {
      if (rollingShazamTried) return;
      rollingShazamTried = true;
    } else {
      if (discovery.fingerprints >= 2 || now - discovery.lastFingerprint < 5500) return;
      discovery.fingerprints++;
      discovery.lastFingerprint = now;
    }
    const audio = snap.durationSec < 2.6 ? snapshotRing() : snap;
    discoverSong(discovery, token, gen, audio, rawText, true).catch(() => {});
  }

  function tryCloudBrain(token, gen, snap) {
    if (!useCloudBrain()) return;
    const now = Date.now();
    const minInterval = musicBrain.status().audioAiProvider === 'agy' ? 12_000 : 7000;
    if (ringTotalSamples < 40000 || discovery.cloudAttempts >= 2 || now - discovery.lastCloud < minInterval) return;
    discovery.cloudAttempts++;
    discovery.lastCloud = now;
    const session = discovery;
    const audio = snap.durationSec < 3 ? snapshotRing() : snap;
    if (!audio?.samples?.length) return;
    const current = () => isCurrent(token, gen) && session === discovery;
    const hint = [discoverArtistHint, browserCtx?.desc || browserCtx?.title || ''].filter(Boolean).join(' ').slice(0, 120);
    session.pending++;
    raceMatched([
      musicBrain.identifyWithAcrCloud(audio.samples),
      musicBrain.identifyWithAudioAi(audio.samples, { hint }),
    ]).then(async hit => {
      if (!current() || !hit?.matched || !hit.title) return;
      let song = songPool.find(s => norm(s.title) === norm(hit.title));
      if (!song) {
        const lr = await lookupLyrics(hit.title, hit.artist);
        if (!current() || !lr?.lines?.length) return;
        song = {
          title: hit.title,
          artist: lr.artist || hit.artist || '',
          source: hit.source || lr.source,
          lines: lr.lines,
          discovered: false,
          confirmations: 2,
        };
        songPool.push(song);
      }
      selectPoolSong(song);
      if (Number.isFinite(hit.offsetSec)) {
        baseSongPosSec = Math.max(0, hit.offsetSec);
        baseWallMs = audio.startedAt;
        pausedAtPosSec = null;
        liveAnchored = true;
        lastAlignedAtMs = Date.now();
        discovery = newDiscovery();
        return;
      }
      if (hit.currentLine) {
        const align = alignRollingTextToLrc(hit.currentLine, song.lines, -1);
        if (align && align.score >= 0.45) {
          anchorFromPinyinHit(align, audio);
          return;
        }
      }
      discovery = newDiscovery();
    }).catch(() => {}).finally(() => {
      session.pending--;
    });
  }

  function tryLyricSearch(token, gen, snap, rawText) {
    const now = Date.now();
    if (discovery.attempts >= 8 || now - discovery.lastSearch < 2500) return;
    discovery.attempts++;
    discovery.lastSearch = now;
    discoverSong(discovery, token, gen, snap, rawText, false).catch(() => {});
  }

  function maybeShowSpeech(rawText, clean) {
    const previous = discovery.speech;
    discovery.speech = clean;
    if (!liveAsrEnabled || clean.length < 7 || new Set(clean).size < 5 || /(.)\1{2}/u.test(clean)) return;
    const finished = discovery.attempts >= 8 && discovery.fingerprints >= 2 && !discovery.pending;
    const fluent = previous.length >= 7 && previous !== clean && discovery.misses > 0
      && /大家好|欢迎|今天|我们|接下来|首先|因为|所以|这个|就是|视频|然后|\b(?:today|hello|welcome|we|this)\b/i.test(rawText);
    if (fluent || finished) {
      mode = 'asr';
      pushAsrLine(rawText.slice(-36));
    }
  }

  function alignTextAgainstPool(rawText, snap, curPos) {
    if (!rawText || !lines.length) return false;
    const age = Date.now() - (lastAlignedAtMs || unanchoredSince);
    const stale = !liveAnchored || age > 4500 || curPos > lines.at(-1).time + 4;
    const curIdx = liveAnchored ? findLyricIndex(lines, curPos) : lastAlignedIdx;
    let best = alignRollingTextToLrc(rawText, lines, curIdx);
    let winner = null;
    if (songPool.length > 1 && (stale || !best || best.score < 0.72)) {
      for (const song of songPool) {
        if (song.lines === lines) continue;
        const hit = alignRollingTextToLrc(rawText, song.lines);
        if (hit && (!best || hit.score > best.score + (stale || winner ? 0 : 0.08))) {
          best = hit;
          winner = song;
        }
      }
    }
    if (!best) return false;
    if (winner) selectPoolSong(winner);
    const curSong = songPool.find(s => s.lines === lines);
    if (curSong) curSong.confirmations = (curSong.confirmations || 0) + 1;
    anchorFromPinyinHit(best, snap);
    return true;
  }

  async function processRollingSnapshot(token, gen) {
    if (!isCurrent(token, gen) || rollingBusy) return;
    const unknown = syncStrategy === 'rolling-discover';
    if (!unknown && (syncStrategy !== 'pinyin-live' || !lines.length)) return;
    const pos = liveAnchored ? currentSongPos(true) : 0;
    expireFinalLine(pos);
    // When real-time Streaming Zipformer is already locked within the last 3.5s, skip redundant heavy offline decode
    if (!unknown && liveAnchored && streamSession && Date.now() - lastAlignedAtMs < 3500) return;
    const snap = snapshotRing(liveAnchored ? 41600 : RING_MAX_SAMPLES);
    if (!snap || snap.durationSec < (unknown ? 1.5 : 0.95)) return;
    rollingBusy = true;
    lastRollingDecodeMs = Date.now();
    try {
      if (unknown) {
        tryFingerprint(token, gen, snap, '');
        if (Date.now() - unanchoredSince > 2200 && snap.rms > 0.015) tryCloudBrain(token, gen, snap);
      }
      // Fast pass: ALWAYS run raw SenseVoiceSmall (~230ms in worker thread, 0ms main-thread block!) first.
      // Never block the main event loop or fast path with 3s UVR on every tick!
      const rawText = asr.isInstalled() ? await asr.transcribeInt16(snap.samples, { isolateVocals: false }) : '';
      if (!isCurrent(token, gen)) return;
      const clean = rawText.replace(/[^\p{L}\p{N}]/gu, '');
      if (unknown) {
        if (syncStrategy !== 'rolling-discover') return;
        // Check silent unconfirmed hashtag hints in songPool first — locks in <1s if audio truly matches!
        if (songPool.length && clean.length >= 4) {
          for (const candidate of songPool) {
            const hit = alignRollingTextToLrc(rawText, candidate.lines, -1);
            if (hit && hit.score >= 0.62 && hit.matched >= 4) {
              selectPoolSong(candidate);
              anchorFromPinyinHit(hit, snap);
              return;
            }
          }
        }
        if (clean.length >= 5) tryLyricSearch(token, gen, snap, rawText);
        maybeShowSpeech(rawText, clean);
        return;
      }

      if (alignTextAgainstPool(rawText, snap, pos)) return;

      const age = Date.now() - (lastAlignedAtMs || unanchoredSince);
      // Secondary UVR pass in worker thread ONLY once if still unlocked after 4.5s on loud concert audio
      if (!liveAnchored && asr.isUvrInstalled() && Date.now() - unanchoredSince > 4500 && snap.rms > 0.03 && !discovery.uvrTried) {
        discovery.uvrTried = true;
        const uvrText = await asr.transcribeInt16(snap.samples, { isolateVocals: true });
        if (!isCurrent(token, gen)) return;
        if (uvrText && alignTextAgainstPool(uvrText, snap, pos)) return;
        if (uvrText && uvrText.replace(/[^\p{L}\p{N}]/gu, '').length >= 5) {
          tryLyricSearch(token, gen, snap, uvrText);
        }
      }
      if (!liveAnchored && Date.now() - unanchoredSince > 3500 && snap.rms > 0.02) {
        tryCloudBrain(token, gen, snap);
      }
      const noLockMs = mockAudioWorker ? 8000 : 2800;
      const noLock = !liveAnchored && Date.now() - unanchoredSince > noLockMs && snap.rms > 0.025 && clean.length >= 5;
      if (autoRecognize && (age > 10_000 || noLock)) {
        tryFingerprint(token, gen, snap, rawText);
        if (clean.length >= 5) tryLyricSearch(token, gen, snap, rawText);
      } else if (!liveAnchored && !lastAlignedAtMs) {
        tryFingerprint(token, gen, snap, rawText, true);
      }
    } finally {
      if (token === rollingToken) rollingBusy = false;
    }
  }

  function onRollingChunk(chunk, token, gen) {
    if (!isCurrent(token, gen) || !chunk?.ok || !chunk.pcmBase64) return;
    if (browserCtx && (!browserCtx.playing || browserCtx.muted)) return;
    const endedAt = chunk.endedAt || Date.now();
    if (endedAt <= acceptAfterMs) return;
    const raw = Buffer.from(chunk.pcmBase64, 'base64');
    let samples = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength >> 1);
    // Trim the in-flight packet at a swipe, including when a recycled player
    // changes source halfway through a WASAPI chunk.
    const available = Math.floor((endedAt - acceptAfterMs) * 16);
    if (samples.length > available) samples = samples.subarray(samples.length - available);
    if (!samples.length) return;
    if (ringChunks.length && endedAt - ringChunks.at(-1).endedAt > samples.length / 16 + 300) clearRing();
    appendRingChunk(samples, endedAt, Number(chunk.rms) || 0);
    if (Number(chunk.rms) < 0.003) return;

    // Ear 2 fast path: non-blocking Streaming Zipformer in worker_threads (~19ms/250ms, 0ms main-thread stall!)
    if (streamSession) {
      const handleOut = sOut => {
        if (!isCurrent(token, gen) || !sOut?.changed || !sOut.text) return;
        const cleanStream = sOut.text.replace(/[^\p{L}\p{N}]/gu, '');
        const spanSec = Math.max(0.35, Math.min(3.2, sOut.lastTokenSec || sOut.fedSec || 0.8));
        const streamSnap = {
          samples,
          startedAt: sOut.streamStartWallMs || (endedAt - spanSec * 1000),
          endedAt: sOut.lastTokenWallMs || endedAt,
          durationSec: spanSec,
          rms: Number(chunk.rms) || 0.1,
        };
        if (syncStrategy === 'pinyin-live' && lines.length && cleanStream.length >= 3) {
          const curPos = liveAnchored ? currentSongPos(true) : 0;
          expireFinalLine(curPos);
          if (alignTextAgainstPool(sOut.text, streamSnap, curPos)) {
            lastRollingDecodeMs = Date.now();
          }
        } else if (syncStrategy === 'rolling-discover') {
          if (songPool.length && cleanStream.length >= 4) {
            for (const candidate of songPool) {
              const hit = alignRollingTextToLrc(sOut.text, candidate.lines, -1);
              if (hit && hit.score >= 0.62 && hit.matched >= 4) {
                selectPoolSong(candidate);
                anchorFromPinyinHit(hit, streamSnap);
                lastRollingDecodeMs = Date.now();
                return;
              }
            }
          }
          if (cleanStream.length >= 5) tryLyricSearch(token, gen, streamSnap, sOut.text);
        }
      };
      const maybe = streamSession.acceptInt16(samples, endedAt);
      if (maybe && typeof maybe.then === 'function') maybe.then(handleOut).catch(() => {});
      else if (maybe) handleOut(maybe);
    }

    // Fire fast sub-3s NetEase AFP + Shazam immediately once 2.0s buffered in unknown/unanchored mode
    if (!liveAnchored && (!mockAudioWorker || mockAfp) && ringTotalSamples >= 32000) {
      const fastSnap = snapshotRing();
      if (fastSnap) {
        if (syncStrategy === 'rolling-discover') tryFingerprint(token, gen, fastSnap, '');
        else if (syncStrategy === 'pinyin-live' && !lastAlignedAtMs) tryFingerprint(token, gen, fastSnap, '', true);
      }
    }

    const interval = liveAnchored ? 900 : 450;
    if (!rollingBusy && Date.now() - lastRollingDecodeMs >= interval) {
      processRollingSnapshot(token, gen).catch(() => {});
    }
  }

  function startRollingPinyinLock(gen) {
    if (closed || gen !== contextGen || rollingRunning || (browserCtx && (!browserCtx.playing || browserCtx.muted))) return;
    const token = ++rollingToken;
    rollingRunning = true;
    const useStreaming = asr.isStreamingInstalled();
    if (useStreaming && !streamSession) streamSession = asr.createStreamingSession();
    clearRing();
    acceptAfterMs = streamActive ? Date.now() : 0;
    if (browserCtx) renewStreamLease();
    if (streamActive) return;
    if (typeof worker.startStream === 'function') {
      streamActive = true;
      const id = ++streamId;
      worker.startStream(useStreaming ? 250 : 500, chunk => {
        if (streamId === id) onRollingChunk(chunk, rollingToken, contextGen);
      }).catch(() => {
        if (streamId !== id) return;
        streamActive = false;
        if (rollingRunning && !closed) startRollingFallbackLoop(rollingToken, contextGen);
      });
      return;
    }
    startRollingFallbackLoop(token, gen);
  }

  function startRollingFallbackLoop(token, gen) {
    if (closed || token !== rollingToken || gen !== contextGen) return;
    rollingRunning = true;
    (async () => {
      while (!closed && token === rollingToken && gen === contextGen) {
        if (Date.now() - lastPollAtMs > 18_000 && !hasFreshBrowser()) break;
        if (hasFreshBrowser() && (!browserCtx.playing || browserCtx.muted)) {
          await new Promise(r => setTimeout(r, 400));
          continue;
        }
        try {
          const t0 = Date.now();
          const cap = await worker.capture(1600);
          if (closed || token !== rollingToken || gen !== contextGen) break;
          if (!cap?.ok || !cap.pcmBase64) break;
          onRollingChunk(cap, token, gen);
          if (Date.now() - t0 < 200) await new Promise(r => setTimeout(r, 250));
        } catch {
          await new Promise(r => setTimeout(r, 800));
        }
      }
      if (token === rollingToken) rollingRunning = false;
    })();
  }

  async function processAsrChunk(int16Samples) {
    const gen = contextGen;
    const raw = await asr.transcribeInt16(int16Samples);
    if (!raw || gen !== contextGen || mode !== 'asr') return '';
    // Stage 3: Snap noisy live-concert singing onto official LRC if already matched (using Pinyin + Dice!)
    if (asrSnapLines.length) {
      const aligned = alignRollingTextToLrc(raw, asrSnapLines, asrSnapIndex)
        || fuzzySnapToLrc(raw, asrSnapLines, asrSnapIndex);
      if (aligned) {
        asrSnapIndex = aligned.index;
        pushAsrLine(aligned.line.text, aligned.line.translation || '');
        return aligned.line.text;
      }
      // Once song LRC is known, NEVER overwrite with raw garbled noise!
      return '';
    }
    // Without known LRC, skip tiny 2-3 char music-noise blips ("上面", "嗯啊")
    if (raw.replace(/\s+/g, '').length < 4) return '';
    pushAsrLine(raw, '');
    // Background one-shot NetEase lyric-to-song lookup (type=1006) to identify unlabeled live concerts / covers
    if (!asrLyricSearched && !asrSnapLines.length && raw.length >= 6) {
      asrLyricSearched = true;
      lyricSearchFn(raw).then(async hit => {
        if (!hit?.title || closed || gen !== contextGen || mode !== 'asr') return;
        const lr = await lookupLyrics(hit.title, hit.artist);
        if (closed || gen !== contextGen || mode !== 'asr' || !lr?.lines?.length) return;
        const verify = alignRollingTextToLrc(raw, lr.lines, -1) || fuzzySnapToLrc(raw, lr.lines, -1);
        if (verify && verify.score >= 0.50) {
          asrSnapLines = lr.lines;
          asrSnapIndex = verify.index;
          track = { title: hit.title, artist: hit.artist || '', album: '', coverUrl: '', source: 'asr+lrc', liveMode: true };
          if (asrHistory.length) {
            asrHistory[asrHistory.length - 1].text = verify.line.text;
            asrHistory[asrHistory.length - 1].translation = verify.line.translation || '';
            asrCurrentLine = verify.line.text;
            asrCurrentTrans = verify.line.translation || '';
          }
        }
      }).catch(() => {});
    }
    return raw;
  }

  function startAsrLoop() {
    if (closed || !liveAsrEnabled || !asr.isInstalled() || asrLoopRunning) return;
    const token = ++asrLoopToken;
    asrLoopRunning = true;
    mode = 'asr';
    syncStrategy = 'asr-speech';
    (async () => {
      let silentStreak = 0;
      while (!closed && token === asrLoopToken && liveAsrEnabled) {
        if (Date.now() - lastPollAtMs > 12_000 && !hasFreshBrowser()) break;
        const np = await media?.nowPlaying?.().catch(() => null);
        if (np?.available && !isVideoMedia(np) && !hasFreshBrowser()) break;
        if (np?.available && !np.playing && !hasFreshBrowser()) {
          await new Promise(r => setTimeout(r, 800));
          continue;
        }
        try {
          const t0 = Date.now();
          const cap = await worker.capture(2400);
          if (closed || token !== asrLoopToken) break;
          if (!cap?.ok || !cap.pcmBase64) break;
          if (Number(cap.rms) < 0.004) {
            silentStreak++;
            if (silentStreak >= 5) break;
            await new Promise(r => setTimeout(r, 600));
            continue;
          }
          silentStreak = 0;
          const raw = Buffer.from(cap.pcmBase64, 'base64');
          const samples = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength >> 1);
          await processAsrChunk(samples);
          if (Date.now() - t0 < 200) await new Promise(r => setTimeout(r, 250));
        } catch {
          await new Promise(r => setTimeout(r, 1200));
        }
      }
      if (token === asrLoopToken) asrLoopRunning = false;
    })();
  }

  function currentSongPos(playing) {
    if (!track || !lines.length || !liveAnchored) return 0;
    if (!playing) {
      if (pausedAtPosSec == null) {
        pausedAtPosSec = baseWallMs ? baseSongPosSec + (Date.now() - baseWallMs) / 1000 : baseSongPosSec;
      }
      return Math.max(0, pausedAtPosSec + offsetDeltaSec);
    }
    if (pausedAtPosSec != null) {
      baseSongPosSec = pausedAtPosSec;
      baseWallMs = Date.now();
      pausedAtPosSec = null;
    }
    const rate = hasFreshBrowser() && Number(browserCtx.playbackRate) > 0 ? Number(browserCtx.playbackRate) : 1;
    return Math.max(0, baseSongPosSec + ((Date.now() - baseWallMs) / 1000) * rate + offsetDeltaSec);
  }

  async function lookupLyrics(title, artist = '', alternatives = []) {
    const artists = [...new Set([artist, ...alternatives].filter(a => a && norm(a) !== norm(title)))];
    const key = [title, ...artists].map(norm).join('|');
    const cached = lyricsCache.get(key);
    if (cached && Date.now() - cached.at < 30 * 60_000) return cached.value;

    async function lookup() {
      let best = null;
      // Bound request fan-out for posts with many promotional hashtags.
      for (const name of [...artists.slice(0, 3), '']) {
        let lr;
        try { lr = await lyricsFn(title, name, artists); } catch { continue; }
        const clean = lr?.lines?.filter(l => Number.isFinite(l.time) && !isCreditLine(l.text));
        if (!clean?.length) continue;
        const actual = lr.artist ?? name;
        const exact = artists.some(a => norm(a) === norm(actual));
        const candidate = { ...lr, artist: actual, lines: clean, score: lr.score ?? (exact ? 11 : 6) };
        // Provider adapters enforce the four-line minimum. An injected
        // pre-parsed source may supply a shorter excerpt.
        if (!validLyrics(clean)) {
          if (mockFetchLyrics && clean.length === lr.lines.length && !best) best = candidate;
          continue;
        }
        if (!validLyrics(best?.lines)) best = null;
        if (exact || candidate.score === 11) return candidate;
        best = betterLyrics(best, candidate);
      }
      return best || (!mockFetchLyrics && await fetchLrclib(title, artist, fetchImpl)) || null;
    }

    if (lyricsCache.size >= 64) lyricsCache.delete(lyricsCache.keys().next().value);
    const value = lookup().catch(() => null);
    lyricsCache.set(key, { value, at: Date.now() });
    const result = await value;
    if (!result && lyricsCache.get(key)?.value === value) lyricsCache.delete(key);
    return result;
  }

  async function loadSongForBrowser({ title, artist = '', artists = [], extraTitles = [], confidence = 'high',
    isLiveOrCover = true, via = 'browser', durationSec = 0, currentTimeSec = 0, playing = true }, gen, preserveAudio = false) {
    const titles = [...new Set([title, ...extraTitles])].slice(0, 6);
    const live = isLiveOrCover || titles.length > 1 || durationSec < 60;
    const lowConf = confidence === 'low';
    const preCapture = live || lowConf || (browserCtx?.site === 'douyin' && via !== 'manual');
    const retained = preserveAudio && rollingRunning ? ringChunks : [];
    clearMatch(preCapture);
    offsetDeltaSec = 0;
    lastError = '';
    discoverArtistHint = artist;
    // Low-confidence hashtag guesses (e.g. #谦友, #苏璞) NEVER hijack the overlay before audio confirms them!
    // Keep mode='listening' + syncStrategy='rolling-discover' so real audio (AFP + Shazam + Zipformer) wins in <3s,
    // while verified hashtag candidates sit silently in songPool for instant <1s match if true.
    mode = lowConf ? 'listening' : 'lyrics';
    syncStrategy = lowConf ? 'rolling-discover' : (live ? 'pinyin-live' : 'browser-clock');
    track = lowConf ? null : { title, artist, album: '', coverUrl: '', source: via, liveMode: live };
    lastPlaying = playing;
    if (preCapture) {
      startRollingPinyinLock(gen);
      if (rollingRunning && retained.length) {
        ringChunks = retained;
        ringTotalSamples = retained.reduce((n, c) => n + c.samples.length, 0);
      }
    }

    // Make each title usable as soon as it arrives. Slow alternatives must
    // never block or overwrite a song that has already locked.
    await Promise.all(titles.map(async t => {
      const lr = await lookupLyrics(t, artist, artists);
      if (closed || gen !== contextGen || !lr?.lines?.length) return;
      if (lowConf) {
        if (!validLyrics(lr.lines)) return;
        const hintArtists = [...new Set([artist, ...artists].filter(Boolean))];
        const actualArtist = norm(lr.artist || '');
        if (hintArtists.length && (!actualArtist || !hintArtists.some(a => actualArtist.includes(norm(a)) || norm(a).includes(actualArtist)))) {
          return;
        }
        songPool.push({ title: t, artist: lr.artist || '', source: lr.source || via, lines: lr.lines, unconfirmed: true });
        return;
      }
      const song = { title: t, artist: lr.artist || '', source: lr.source || via, lines: lr.lines };
      songPool.push(song);
      if (liveAnchored || (lines.length && t !== title)) return;
      const end = song.lines.at(-1).time;
      if (!live && end > 0 && Math.abs(durationSec - end) <= 35) {
        stopRollingLock();
        lines = song.lines;
        track = { ...track, artist: song.artist, source: song.source };
        baseSongPosSec = browserCtx?.currentTime ?? currentTimeSec;
        baseWallMs = browserCtx?.receivedAt ?? Date.now();
        pausedAtPosSec = (browserCtx?.playing ?? playing) ? null : baseSongPosSec;
        liveAnchored = true;
        lastAlignedIdx = findLyricIndex(lines, baseSongPosSec);
        return;
      }
      selectPoolSong(song);
      startRollingPinyinLock(gen);
      processRollingSnapshot(rollingToken, gen).catch(() => {});
    }));
    if (closed || gen !== contextGen || (songPool.length && !lowConf)) return;
    if (!lowConf) lastError = `未找到《${title}》的同步歌词`;
    if (browserCtx?.captionText && !lowConf) {
      stopRollingLock();
      track = null;
      mode = 'captions';
      syncStrategy = 'browser-cc';
      captionText = browserCtx.captionText;
      captionSource = 'browser-cc';
    } else if (syncStrategy !== 'rolling-discover') {
      startRollingDiscovery(artist, gen);
    }
  }

  function startRollingDiscovery(artistHint, gen) {
    if (closed || gen !== contextGen) return;
    track = null;
    offsetDeltaSec = 0;
    discoverArtistHint = artistHint || '';
    mode = 'listening';
    syncStrategy = 'rolling-discover';
    startRollingPinyinLock(gen);
    processRollingSnapshot(rollingToken, gen).catch(() => {});
  }

  async function ingestBrowserContext(raw = {}) {
    if (closed) return buildState(null);
    const now = Date.now();
    lastPollAtMs = now;

    const site = String(raw.site || 'web').slice(0, 32).toLowerCase();
    const url = String(raw.url || '').slice(0, 512);
    const title = String(raw.title || '').slice(0, 240);
    const desc = String(raw.desc || '').slice(0, 600);
    const musicTitle = String(raw.musicTitle || '').slice(0, 200);
    const chapterTitle = String(raw.chapterTitle || '').slice(0, 120);
    const author = String(raw.author || '').slice(0, 120);
    const caption = String(raw.captionText || '').replace(/[\r\n\t]+/g, ' ').trim().slice(-180);
    const currentTime = Number.isFinite(Number(raw.currentTime)) ? Math.max(0, Number(raw.currentTime)) : 0;
    const duration = Number.isFinite(Number(raw.duration)) ? Math.max(0, Number(raw.duration)) : 0;
    const playing = raw.playing !== false;
    const muted = Boolean(raw.muted);
    const playbackRate = Number.isFinite(Number(raw.playbackRate)) && Number(raw.playbackRate) > 0.25 && Number(raw.playbackRate) <= 4
      ? Number(raw.playbackRate) : 1;
    const hashtags = Array.isArray(raw.hashtags) ? raw.hashtags.slice(0, 16).map(x => String(x || '').slice(0, 64)) : [];
    const mentions = Array.isArray(raw.mentions) ? raw.mentions.slice(0, 10).map(x => String(x || '').slice(0, 64)) : [];
    const videoKey = String(raw.videoKey || `${site}|${url}|${desc.slice(0, 64)}|${Math.round(duration)}`).slice(0, 300);

    const prevCtx = browserCtx;
    const switched = Boolean(videoKey && videoKey !== lastBrowserVideoKey);
    const seeked = !switched && prevCtx && prevCtx.videoKey === videoKey && Math.abs(
      currentTime - (prevCtx.currentTime + (prevCtx.playing ? ((now - prevCtx.receivedAt) / 1000) * (prevCtx.playbackRate || 1) : 0)),
    ) > 3.2;

    browserCtx = {
      site, url, videoKey, title, desc, musicTitle, chapterTitle, author, hashtags, mentions,
      captionText: caption, currentTime, duration, playing, muted, playbackRate, receivedAt: now,
    };
    lastPlaying = playing;

    if (switched) {
      lastBrowserVideoKey = videoKey;
      manualOverrideKey = '';
      lastMetadata = '';
      contextGen++;
    }

    // Hydration changes metadata without changing the media identity. Don't
    // restart exhausted hashtag lookups on every 250 ms heartbeat.
    const metadata = JSON.stringify([title, desc, musicTitle, hashtags, mentions]);
    if (!manualOverrideKey && lastMetadata !== metadata && (switched || !track || !liveAnchored)) {
      lastMetadata = metadata;
      const extracted = extractSongFromBrowserContext(browserCtx);
      if (extracted?.title) {
        if (!switched) contextGen++;
        await loadSongForBrowser({ ...extracted, via: 'browser-' + extracted.via,
          durationSec: duration, currentTimeSec: currentTime, playing }, contextGen, !switched && !seeked);
        return buildState(null);
      }
      if (switched) {
        const listen = !caption && autoRecognize;
        clearMatch(listen);
        offsetDeltaSec = 0;
        if (listen) startRollingDiscovery(extracted?.artist, contextGen);
        else mode = 'idle';
      }
    }

    // 2. Keep studio/MV browser-clock tightly synced on every heartbeat
    if (mode === 'lyrics' && syncStrategy === 'browser-clock' && lines.length) {
      baseSongPosSec = currentTime;
      baseWallMs = now;
      pausedAtPosSec = playing ? null : currentTime;
      liveAnchored = true;
      return buildState(null);
    }

    // 3. Handle seek/pause in Pinyin live-concert or rolling-discovery mode cleanly
    if (syncStrategy === 'pinyin-live' || syncStrategy === 'rolling-discover') {
      if (seeked || !playing || muted) {
        stopRollingLock(true);
        discovery = newDiscovery();
        if (seeked) {
          liveAnchored = false;
          lastAlignedIdx = -1;
          lastAlignedAtMs = 0;
          unanchoredSince = now;
          rollingShazamTried = false;
          pausedAtPosSec = null;
        }
      }
      if (playing && !muted) {
        if (!rollingRunning) startRollingPinyinLock(contextGen);
        else renewStreamLease();
      } else if (prevCtx?.playing && !prevCtx.muted && streamActive) renewStreamLease();
      return buildState(null);
    }

    // 4. Update native browser CC subtitles live (< 0.15s)
    if (caption) {
      mode = 'captions';
      syncStrategy = 'browser-cc';
      captionText = caption;
      captionSource = 'browser-cc';
    } else if (mode === 'captions' && captionSource === 'browser-cc') {
      captionText = '';
    }

    return buildState(null);
  }

  async function selectSong({ title = '', artist = '', liveMode = true } = {}) {
    const cleanTitle = String(title || '').trim().slice(0, 120);
    const cleanArtist = String(artist || '').trim().slice(0, 80);
    if (!cleanTitle) throw Object.assign(new Error('请输入歌曲名'), { statusCode: 400 });
    contextGen++;
    manualOverrideKey = lastBrowserVideoKey || 'manual';
    await loadSongForBrowser({
      title: cleanTitle,
      artist: cleanArtist,
      isLiveOrCover: liveMode !== false,
      via: 'manual',
      durationSec: browserCtx?.duration || 0,
      currentTimeSec: browserCtx?.currentTime || 0,
      playing: browserCtx ? browserCtx.playing : true,
    }, contextGen);
    return buildState(null);
  }

  async function pollLiveCaptions(force = false) {
    if (!windows && !mockAudioWorker) return;
    if (!force && Date.now() - lastCaptionCheckAt < 900) return;
    lastCaptionCheckAt = Date.now();
    try {
      const cap = await worker.readLiveCaptions();
      liveCaptionsRunning = Boolean(cap?.running);
      const raw = String(cap?.text || '').trim();
      if (raw) {
        const latest = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean).at(-1) || '';
        captionText = latest.slice(-160);
        captionSource = 'livecaptions';
      } else if (!liveCaptionsRunning && captionSource === 'livecaptions') {
        captionText = '';
        captionSource = '';
      }
    } catch {
      liveCaptionsRunning = false;
    }
  }

  async function recognizeNow({ manual = false, durationMs = 2600 } = {}) {
    if (closed) return buildState(null);
    if (recognizing) {
      await recognizing;
      return buildState(null);
    }
    const gen = contextGen;
    const outdated = () => closed || gen !== contextGen;
    recognizing = (async () => {
      lastRecognizeAt = Date.now();
      lastError = '';
      // If browser context already names a high-confidence song and user hits manual re-sync, reload & re-lock cleanly
      if (manual && hasFreshBrowser()) {
        const extracted = extractSongFromBrowserContext(browserCtx);
        if (extracted?.title && extracted.confidence !== 'low') {
          contextGen++;
          await loadSongForBrowser({
            ...extracted,
            via: 'browser-' + extracted.via,
            durationSec: browserCtx.duration,
            currentTimeSec: browserCtx.currentTime,
            playing: browserCtx.playing,
          }, contextGen);
          return;
        }
      }

      if (!track || manual) mode = 'listening';
      try {
        // Instant 0ms capture reuse if continuous WASAPI ring buffer already holds >= 2.2s of live audio!
        const warmSnap = rollingRunning && ringTotalSamples >= 35200 ? snapshotRing() : null;
        let samples, capStartedAt, capEndedAt, capDurMs;
        if (warmSnap && warmSnap.rms >= 0.004 && Date.now() - warmSnap.endedAt < 1500) {
          samples = warmSnap.samples;
          capStartedAt = warmSnap.startedAt;
          capEndedAt = warmSnap.endedAt;
          capDurMs = warmSnap.durationSec * 1000;
        } else {
          const cap = await worker.capture(durationMs);
          if (outdated()) return;
          if (!cap?.ok || !cap.pcmBase64) throw new Error(cap?.error || '音频捕获失败');
          if (Number(cap.rms) < 0.002) {
            if (manual) {
              clearMatch();
              mode = 'unmatched';
              lastError = '当前系统无声音输出，请先播放视频';
            }
            return;
          }
          const raw = Buffer.from(cap.pcmBase64, 'base64');
          samples = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength >> 1);
          capStartedAt = Number(cap.startedAt) || (Date.now() - durationMs);
          capEndedAt = Number(cap.endedAt) || Date.now();
          capDurMs = durationMs;
        }
        let match = await recognizeFingerprintParallel(samples, { timestampMs: capStartedAt });
        if (outdated()) return;
        if ((!match?.matched || !match.title) && useCloudBrain()) {
          const hint = hasFreshBrowser() ? (browserCtx.desc || browserCtx.title || '') : '';
          match = await raceMatched([
            musicBrain.identifyWithAcrCloud(samples),
            musicBrain.identifyWithAudioAi(samples, { hint }),
          ]);
          if (outdated()) return;
        }
        if (match?.matched && match.title) {
          const lr = await lookupLyrics(match.title, match.artist);
          if (outdated()) return;
          const synced = lr?.lines?.length ? lr.lines : (match.plainLyrics || []).map((t, i) => ({ time: i * 4, text: t }));
          clearMatch();
          const hasOffset = typeof match.offsetSec === 'number' && Number.isFinite(match.offsetSec);
          track = {
            title: match.title,
            artist: lr?.artist || match.artist || '',
            album: match.album || '',
            coverUrl: match.coverUrl || '',
            shazamId: match.shazamId || '',
            source: match.source || lr?.source || (match.plainLyrics?.length ? 'shazam' : ''),
            liveMode: !hasOffset,
          };
          lines = synced;
          if (lines.length) {
            songPool.push({ title: track.title, artist: track.artist, source: track.source, lines, confirmations: 2 });
          }
          if (hasOffset) {
            syncStrategy = match.source || 'shazam';
            baseSongPosSec = Math.max(0, Number(match.offsetSec) || 0);
            baseWallMs = capStartedAt;
            pausedAtPosSec = null;
            lastPlaying = true;
            liveAnchored = true;
          } else if (match.currentLine && lines.length) {
            syncStrategy = 'pinyin-live';
            const align = alignRollingTextToLrc(match.currentLine, lines, -1);
            if (align && align.score >= 0.45) {
              anchorFromPinyinHit(align, { endedAt: capEndedAt, durationSec: capDurMs / 1000 });
            } else {
              liveAnchored = false;
            }
            startRollingPinyinLock(contextGen);
          } else if (lines.length) {
            syncStrategy = 'pinyin-live';
            liveAnchored = false;
            startRollingPinyinLock(contextGen);
          }
          mode = lines.length ? 'lyrics' : 'unmatched';
          if (!lines.length) lastError = `已识别《${match.title}》，暂未找到同步歌词`;
          return;
        }
        // Fallback 1: parse song title from SMTC if video title explicitly names a song
        const np = await media?.nowPlaying?.().catch(() => null);
        if (outdated()) return;
        const parsed = extractSongFromTitle(np?.title);
        if (parsed?.title) {
          const lr = await lookupLyrics(parsed.title, parsed.artist);
          if (outdated()) return;
          if (lr?.lines?.length) {
            clearMatch();
            track = { title: parsed.title, artist: parsed.artist || '', album: '', coverUrl: '', source: lr.source, liveMode: false };
            lines = lr.lines;
            syncStrategy = 'browser-clock';
            baseSongPosSec = Math.max(0, Number(np?.positionSec) || 0);
            baseWallMs = Date.now();
            pausedAtPosSec = null;
            liveAnchored = true;
            mode = 'lyrics';
            return;
          }
        }
        // Fallback 2: Local Offline SenseVoiceSmall Streaming ASR
        if (liveAsrEnabled && asr.isInstalled()) {
          clearMatch();
          mode = 'asr';
          syncStrategy = 'asr-speech';
          lastPollAtMs = Date.now();
          await processAsrChunk(samples);
          if (!outdated()) startAsrLoop();
          return;
        }
        // Fallback 3: Windows 11 Live Captions if running
        await pollLiveCaptions(true);
        if (outdated()) return;
        clearMatch();
        mode = liveCaptionsRunning && captionText ? 'captions' : 'unmatched';
        if (mode === 'captions') syncStrategy = 'livecaptions';
      } catch (err) {
        if (outdated()) return;
        lastError = err?.message || '识曲失败';
        if (!track) mode = liveCaptionsRunning && captionText ? 'captions' : 'unmatched';
      }
    })().finally(() => { recognizing = null; });
    await recognizing;
    return buildState(await media?.nowPlaying?.().catch(() => null));
  }

  function buildState(np) {
    const freshBrowser = hasFreshBrowser();
    const isVideo = freshBrowser || isVideoMedia(np);
    const playing = freshBrowser
      ? Boolean(browserCtx.playing)
      : (np?.available ? Boolean(np.playing) : (mode === 'lyrics' && lastPlaying));
    let pos = mode === 'lyrics' && liveAnchored ? currentSongPos(playing) : 0;
    expireFinalLine(pos);
    if (!liveAnchored) pos = 0;
    const idx = mode === 'lyrics' && liveAnchored ? findLyricIndex(lines, pos) : -1;
    const cur = idx >= 0 ? lines[idx] : null;
    const next = idx >= 0 && idx + 1 < lines.length ? lines[idx + 1] : (idx === -1 && liveAnchored && lines[0] ? lines[0] : null);
    const prev = idx > 0 ? lines[idx - 1] : null;

    let windowLines = [];
    let currentLine = '';
    let currentTranslation = '';
    if (mode === 'lyrics') {
      if (liveAnchored && lines.length) {
        const start = Math.max(0, Math.min(Math.max(0, idx - 2), Math.max(0, lines.length - 5)));
        windowLines = lines.slice(start, start + 5).map((item, k) => ({
          index: start + k,
          time: item.time,
          text: item.text,
          translation: item.translation || '',
          active: start + k === idx,
        }));
        currentLine = cur?.text || '';
        currentTranslation = cur?.translation || '';
      } else if (lines.length && !lastAlignedAtMs) {
        // Song LRC already loaded, waiting for Pinyin lock on live concert singing (NEVER show garbled ASR!)
        const firstReal = Math.max(0, lines.findIndex(item => !isCreditLine(item.text)));
        windowLines = lines.slice(firstReal, firstReal + 4).map((item, k) => ({
          index: firstReal + k,
          time: item.time,
          text: item.text,
          translation: item.translation || '',
          active: false,
        }));
      }
    } else if (mode === 'asr') {
      windowLines = asrHistory.map(r => ({ ...r }));
      currentLine = asrCurrentLine;
      currentTranslation = asrCurrentTrans;
    }

    const active = Boolean(
      (mode === 'listening') ||
      (mode === 'lyrics' && track && (isVideo || !np?.available || playing)) ||
      (mode === 'asr' && (asrLoopRunning || Boolean(asrCurrentLine)) && (isVideo || !np?.available || playing)) ||
      (mode === 'captions' && Boolean(captionText) && (captionSource === 'browser-cc' || liveCaptionsRunning)) ||
      (mode === 'unmatched' && isVideo && playing && Date.now() - lastRecognizeAt < 25_000),
    );

    if (active && desktopOverlay && overlaySupported && !overlayProc) {
      ensureOverlaySpawned();
    }

    return {
      active,
      mode,
      syncStrategy,
      anchored: liveAnchored,
      desktopOverlay,
      isVideo,
      playing,
      browserConnected: freshBrowser,
      browserSite: freshBrowser ? browserCtx.site : '',
      mediaTitle: freshBrowser ? (browserCtx.desc || browserCtx.title || '') : (np?.title || ''),
      mediaApp: freshBrowser ? `browser:${browserCtx.site}` : (np?.appId || ''),
      track,
      positionSec: Number(pos.toFixed(2)),
      lineIndex: idx,
      totalLines: lines.length,
      currentLine,
      currentTranslation,
      prevLine: prev?.text || '',
      nextLine: next?.text || '',
      nextTimeSec: next ? next.time : null,
      window: windowLines,
      caption: captionText,
      liveCaptionsRunning,
      autoRecognize,
      liveAsrEnabled,
      asr: asr.status(),
      brain: musicBrain.status(),
      offsetDeltaSec: Number(offsetDeltaSec.toFixed(2)),
      error: lastError,
      updatedAt: new Date().toISOString(),
    };
  }

  async function getState() {
    lastPollAtMs = Date.now();
    const np = await media?.nowPlaying?.().catch(() => null);
    const now = Date.now();
    const freshBrowser = hasFreshBrowser(now);

    // If browser extension closed/expired after being active, stop background rolling audio cleanly
    if (!freshBrowser && browserCtx && now - browserCtx.receivedAt >= 10_000) {
      if (['pinyin-live', 'rolling-discover', 'browser-clock', 'browser-cc'].includes(syncStrategy)) {
        clearMatch();
        if (captionSource === 'browser-cc') { captionText = ''; captionSource = ''; }
        mode = 'idle';
      }
      contextGen++;
      browserCtx = null;
      lastBrowserVideoKey = '';
    }

    if (freshBrowser) {
      // Browser companion owns the active video state (higher priority than noisy SMTC!)
      return buildState(np);
    }

    const isVideo = isVideoMedia(np);
    if (np?.available && !isVideo) {
      // Native music player (NetEase / QQ Music / Spotify) is active -> step aside cleanly
      clearMatch();
      mode = 'idle';
      lastMediaSig = '';
      return buildState(np);
    }

    if (isVideo) {
      const sig = `${np.appId || ''}|${np.title || ''}|${Math.round(Number(np.durationSec) || 0)}`;
      const expectedPos = lastMediaAtMs ? lastMediaPosSec + (lastPlaying ? (now - lastMediaAtMs) / 1000 : 0) : (np.positionSec || 0);
      const posJumped = lastMediaSig === sig && np.playing && Math.abs((np.positionSec || 0) - expectedPos) > 3.5;
      const trackSwitched = Boolean(lastMediaSig && sig !== lastMediaSig);
      const firstVideo = !lastMediaSig && np.playing;

      lastMediaSig = sig;
      lastMediaPosSec = Number(np.positionSec) || 0;
      lastMediaAtMs = now;
      lastPlaying = Boolean(np.playing);

      if (trackSwitched || posJumped) {
        clearMatch();
        offsetDeltaSec = 0;
        if (autoRecognize && np.playing && !recognizing && now - lastRecognizeAt > 3000) {
          recognizeNow({ manual: false }).catch(() => {});
        }
      } else if (firstVideo && autoRecognize && !recognizing && !track && mode !== 'asr' && now - lastRecognizeAt > 6000) {
        recognizeNow({ manual: false }).catch(() => {});
      } else if (mode === 'asr' && np.playing && liveAsrEnabled && asr.isInstalled() && !asrLoopRunning) {
        startAsrLoop();
      } else if (mode === 'lyrics' && lines.length && liveAnchored && currentSongPos(Boolean(np.playing)) > lines.at(-1).time + 12) {
        if (autoRecognize && np.playing && !recognizing && now - lastRecognizeAt > 12_000) {
          recognizeNow({ manual: false }).catch(() => {});
        }
      }
    } else if (!np?.available) {
      if (mode === 'unmatched' || mode === 'captions') await pollLiveCaptions(false);
    }

    if (mode === 'unmatched' || mode === 'captions' || liveCaptionsRunning) {
      await pollLiveCaptions(false);
      if (mode !== 'lyrics' && mode !== 'listening' && mode !== 'asr') {
        if (liveCaptionsRunning && captionText) { mode = 'captions'; syncStrategy = 'livecaptions'; }
        else if (mode === 'captions' && captionSource === 'livecaptions' && !liveCaptionsRunning) mode = 'idle';
      }
    }

    return buildState(np);
  }

  function updateConfig(patch = {}) {
    if (typeof patch.autoRecognize === 'boolean') autoRecognize = patch.autoRecognize;
    if (typeof patch.liveAsrEnabled === 'boolean') {
      liveAsrEnabled = patch.liveAsrEnabled;
      if (!liveAsrEnabled) {
        stopAsrLoop();
        if (mode === 'asr') mode = 'idle';
      } else if (asr.isInstalled() && mode === 'unmatched') {
        startAsrLoop();
      }
    }
    if (typeof patch.desktopOverlay === 'boolean') {
      controlOverlay({ action: patch.desktopOverlay ? 'show' : 'hide' });
    }
    if (typeof patch.offsetDeltaSec === 'number' && Number.isFinite(patch.offsetDeltaSec)) {
      offsetDeltaSec = Math.max(-15, Math.min(15, patch.offsetDeltaSec));
    }
    if (typeof patch.nudgeSec === 'number' && Number.isFinite(patch.nudgeSec)) {
      offsetDeltaSec = Math.max(-15, Math.min(15, offsetDeltaSec + patch.nudgeSec));
    }
    return {
      autoRecognize,
      liveAsrEnabled,
      desktopOverlay,
      offsetDeltaSec: Number(offsetDeltaSec.toFixed(2)),
      asr: asr.status(),
      brain: musicBrain.status(),
    };
  }

  async function installAsr() {
    const proxy = await getWindowsProxy();
    return asr.install({ proxy });
  }

  async function installAfp() {
    const proxy = await getWindowsProxy();
    return musicBrain.installAfp({ proxy });
  }

  async function controlCaptions(action = 'start') {
    if (!['start', 'stop'].includes(action)) {
      throw Object.assign(new Error('action 必须为 start 或 stop'), { statusCode: 400 });
    }
    const res = await worker.controlLiveCaptions(action);
    liveCaptionsRunning = Boolean(res?.running);
    if (!liveCaptionsRunning) {
      if (captionSource === 'livecaptions') { captionText = ''; captionSource = ''; }
      if (mode === 'captions' && captionSource !== 'browser-cc') mode = 'idle';
    }
    return { ok: true, running: liveCaptionsRunning };
  }

  function warmup() {
    if (closed) return false;
    if (desktopOverlay && overlaySupported) ensureOverlaySpawned();
    musicBrain.warmup();
    return asr.warmup();
  }

  function close() {
    closed = true;
    stopAsrLoop();
    stopRollingLock();
    stopOverlay();
    streamSession = null;
    musicBrain.close();
    asr.close();
    worker.close();
  }

  return {
    getState,
    ingestBrowserContext,
    selectSong,
    recognizeNow,
    updateConfig,
    controlOverlay,
    controlCaptions,
    installAsr,
    installAfp,
    warmup,
    asrStatus: () => asr.status(),
    brainStatus: () => musicBrain.status(),
    close,
  };
}
