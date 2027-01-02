// Multi-Ear Music Recognition Brain — GPL-3.0-only
// 1) Local NetEase Cloud Music AFP (afp.wasm runtime sidecar -> interface.music.163.com/api/music/audio/match)
// 2) Zero-Key Antigravity CLI Multimodal Ear (pre-warmed `agy --model gemini-helium-low` stream-json worker!)
// 3) Cloud Multimodal Audio AI (Gemini Native Audio / OpenAI-compatible Qwen-Omni / GPT-4o Audio)
//    — understands live concerts, piano/guitar covers, humming, remixes, and current lyric line like a human!
// 4) Cloud ACRCloud Music + Humming + Live API (HMAC-SHA1 signed multipart /v1/identify)

import { execFile, spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import vm from 'node:vm';

const execFileAsync = promisify(execFile);

export function defaultAfpDir() {
  const base = process.env.LOCALAPPDATA || join(homedir(), '.undef');
  return join(base, 'SymHub', 'sidecars', 'afp');
}

export function defaultAgyBrainDir() {
  const base = process.env.LOCALAPPDATA || join(homedir(), '.undef');
  return join(base, 'SymHub', 'sidecars', 'agy-brain');
}

function findAgyBinary(executable) {
  if (executable === false) return null;
  const candidates = [];
  if (executable) candidates.push(executable);
  else {
    const paths = (process.env.PATH || '').split(delimiter).map(d => d.replace(/^"|"$/g, ''));
    if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
      paths.push(join(process.env.LOCALAPPDATA, 'agy', 'bin'));
    }
    for (const dir of paths.filter(isAbsolute)) {
      candidates.push(join(dir, process.platform === 'win32' ? 'agy.exe' : 'agy'));
    }
  }
  for (const path of candidates) {
    if (!isAbsolute(path)) continue;
    try {
      if (!statSync(path).isFile()) continue;
      if (/\.[cm]?js$/i.test(path)) return { command: process.execPath, args: [path] };
      if (process.platform !== 'win32' || /\.exe$/i.test(path)) return { command: path, args: [] };
    } catch {}
  }
  return null;
}

// Encode 16kHz mono Int16 PCM into a standard 44-byte RIFF WAV buffer (~110KB for 3.5s)
export function encodeWav16k(int16Samples) {
  const dataBytes = int16Samples.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20);  // PCM format
  buf.writeUInt16LE(1, 22);  // Mono
  buf.writeUInt32LE(16000, 24); // Sample rate
  buf.writeUInt32LE(32000, 28); // Byte rate
  buf.writeUInt16LE(2, 32);  // Block align
  buf.writeUInt16LE(16, 34); // Bits per sample
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  Buffer.from(int16Samples.buffer, int16Samples.byteOffset, dataBytes).copy(buf, 44);
  return buf;
}

// Downsample 16kHz Int16 mono -> 8kHz Float32 mono (zero-padded to 3s when 2.0s <= dur < 3.0s for fast sub-3s AFP!)
function int16ToFloat8k(int16Samples, minSec = 3, maxSec = 3) {
  const srcLen = Math.min(maxSec * 8000, Math.floor(int16Samples.length / 2));
  const out = new Float32Array(Math.max(minSec * 8000, srcLen));
  for (let i = 0; i < srcLen; i++) {
    out[i] = (int16Samples[i * 2] + int16Samples[i * 2 + 1]) / 65536;
  }
  return out;
}

function parseJsonLoose(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  const candidate = (fenced ? fenced[1] : s).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(candidate.slice(start, end + 1)); } catch { return null; }
}

const AUDIO_AI_PROMPT = [
  'You are an expert human music listener with encyclopedic knowledge of Mandarin, Cantonese, English, Japanese, and Korean songs.',
  'Listen carefully to this short audio clip (it may be a studio track, live concert with crowd cheering, piano/guitar cover, acoustic remix, DJ edit, or humming).',
  'Identify the exact song and, if vocals are audible, the exact official lyric line being sung near the END of the clip.',
  'Reply ONLY with strict JSON (no markdown, no explanation):',
  '{"isMusic":true,"title":"exact song title without brackets","artist":"original artist name","currentLine":"exact lyric line sung at end of clip or empty string","confidence":0.0}',
  'If it is pure speech/talking with no recognizable song, return {"isMusic":false,"title":"","artist":"","currentLine":"","confidence":0}.',
].join('\n');

export function createMusicBrain({
  afpDir = defaultAfpDir(),
  agyBrainDir = defaultAgyBrainDir(),
  agyExecutable,
  getConfig = () => ({}),
  fetchImpl = globalThis.fetch,
  mockAfp,
  mockAudioAi,
  mockAgyCli,
  mockAcrCloud,
} = {}) {
  let afpEncoder = null;
  let afpFailed = false;
  let afpInstalling = null;
  let closed = false;

  const agyBin = mockAgyCli ? { command: 'mock', args: [] } : findAgyBinary(agyExecutable);
  let agyWorker = null; // { proc, model, readyPromise, ready, pending, idleTimer }
  let agyInflight = false;

  function killAgyWorker(w = agyWorker) {
    if (!w) return;
    if (agyWorker === w) agyWorker = null;
    clearTimeout(w.idleTimer);
    if (w.pending) {
      const p = w.pending;
      w.pending = null;
      clearTimeout(p.timer);
      p.resolve(null);
    }
    try { w.proc.stdin.end(); } catch {}
    const p = w.proc;
    const t = setTimeout(() => { try { if (p.exitCode === null) p.kill(); } catch {} }, 800);
    t.unref?.();
  }

  function spawnWarmAgyWorker(model) {
    if (closed || !agyBin || mockAgyCli) return null;
    if (agyWorker && agyWorker.model === model && agyWorker.proc.exitCode === null) return agyWorker;
    if (agyWorker) killAgyWorker(agyWorker);
    try { mkdirSync(agyBrainDir, { recursive: true }); } catch {}
    const args = [
      ...agyBin.args,
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--model', model || 'gemini-helium-low',
      '--mode', 'auto',
      '--disable-slash-commands',
    ];
    const proc = spawn(agyBin.command, args, {
      cwd: agyBrainDir,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const w = { proc, model: model || 'gemini-helium-low', ready: false, pending: null, idleTimer: null, readyPromise: null };
    const touchIdle = () => {
      clearTimeout(w.idleTimer);
      w.idleTimer = setTimeout(() => { if (!w.pending) killAgyWorker(w); }, 5 * 60_000);
      w.idleTimer.unref?.();
    };
    w.touchIdle = touchIdle;
    touchIdle();
    w.readyPromise = new Promise(resolve => {
      const bootTimer = setTimeout(() => resolve(false), 18_000);
      bootTimer.unref?.();
      const rl = createInterface({ input: proc.stdout });
      rl.on('line', line => {
        let ev;
        try { ev = JSON.parse(line); } catch { return; }
        if (ev.event === 'init') {
          w.ready = true;
          clearTimeout(bootTimer);
          resolve(true);
        } else if (ev.event === 'result' && w.pending) {
          const p = w.pending;
          w.pending = null;
          clearTimeout(p.timer);
          p.resolve(ev.result);
        }
      });
      proc.once('exit', () => {
        clearTimeout(bootTimer);
        if (!w.ready) resolve(false);
        if (w.pending) {
          const p = w.pending;
          w.pending = null;
          clearTimeout(p.timer);
          p.resolve(null);
        }
        if (agyWorker === w) agyWorker = null;
      });
      proc.once('error', () => {
        clearTimeout(bootTimer);
        resolve(false);
        if (agyWorker === w) agyWorker = null;
      });
    });
    agyWorker = w;
    return w;
  }

  function afpPaths() {
    return {
      wasm: join(afpDir, 'afp.wasm'),
      bundle: join(afpDir, 'sandbox.bundle.js'),
    };
  }

  function isAfpInstalled() {
    if (mockAfp) return true;
    const p = afpPaths();
    return existsSync(p.wasm) && existsSync(p.bundle);
  }

  function ensureAfpLoaded() {
    if (afpEncoder) return afpEncoder;
    if (afpFailed || !isAfpInstalled()) return null;
    try {
      const p = afpPaths();
      const req = createRequire(p.bundle);
      let code = readFileSync(p.bundle, 'utf8');
      code = code.replace(/const\s*\{\s*AudioContext\s*\}\s*=\s*require\(['"]web-audio-api-cjs['"]\);?/, '');
      code += '\nmodule.exports.encodePcm8k = async (f32) => NeteaseRecordArrayToBase64(f32);';
      const mod = { exports: {} };
      const procProxy = new Proxy(process, {
        get(target, prop) {
          if (prop === 'cwd') return () => afpDir;
          const v = target[prop];
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
      vm.runInNewContext(code, {
        require: req,
        module: mod,
        exports: mod.exports,
        __dirname: afpDir,
        __filename: p.bundle,
        process: procProxy,
        Buffer,
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        URL,
        WebAssembly,
        Uint8Array,
        Int8Array,
        Int16Array,
        Int32Array,
        Float32Array,
        Float64Array,
        ArrayBuffer,
        DataView,
      });
      afpEncoder = mod.exports.encodePcm8k;
      return afpEncoder;
    } catch {
      afpFailed = true;
      return null;
    }
  }

  async function installAfp({ proxy = '' } = {}) {
    if (isAfpInstalled()) return { installed: true };
    if (afpInstalling) return afpInstalling;
    afpInstalling = (async () => {
      await mkdir(afpDir, { recursive: true });
      const p = afpPaths();
      const base = 'https://raw.githubusercontent.com/MelodyYuuka/NeteaseCloudMusic-Audio-Recognize/main';
      for (const [file, target] of [['afp.wasm', p.wasm], ['sandbox.bundle.js', p.bundle]]) {
        if (existsSync(target)) continue;
        const args = ['-fSL', '--max-time', '45', '-o', target];
        if (proxy) args.push('--proxy', proxy);
        args.push(`${base}/${file}`);
        await execFileAsync('curl.exe', args, { windowsHide: true, timeout: 50_000 });
      }
      afpFailed = false;
      return { installed: isAfpInstalled() };
    })().finally(() => { afpInstalling = null; });
    return afpInstalling;
  }

  // Ear 1B: NetEase Cloud Music official audio fingerprint (works on >= 2.0s audio in ~0.4-0.6s!)
  async function recognizeNeteaseAfp(int16Samples) {
    if (mockAfp) return mockAfp(int16Samples);
    if (!int16Samples || int16Samples.length < 16000 * 2.0) return { matched: false };
    const encode = ensureAfpLoaded();
    if (!encode) return { matched: false };
    try {
      const durSec = Math.min(4, Math.max(3, Math.ceil(int16Samples.length / 16000)));
      const f8k = int16ToFloat8k(int16Samples, 3, durSec);
      const fp = await encode(f8k);
      if (!fp) return { matched: false };
      const body = new URLSearchParams({
        sessionId: randomUUID(),
        algorithmCode: 'shazam_v2',
        duration: String(durSec),
        rawdata: fp,
        times: '1',
        decrypt: '1',
      }).toString();
      const res = await fetchImpl('https://interface.music.163.com/api/music/audio/match', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'User-Agent': 'Mozilla/5.0',
          Referer: 'https://music.163.com/',
        },
        body,
        signal: AbortSignal.timeout(3800),
      });
      if (!res.ok) return { matched: false };
      const data = await res.json();
      const results = Array.isArray(data?.data?.result) ? data.data.result : [];
      if (!results.length) return { matched: false };
      // Prefer a real single/album track whose startTime is within reasonable song duration (< 8 min)
      const pick = results.find(r => r?.song?.name && Number(r.startTime) >= 0 && Number(r.startTime) < 480_000) || results[0];
      const song = pick?.song;
      if (!song?.name) return { matched: false };
      const offsetMs = Number(pick.startTime);
      const validOffset = Number.isFinite(offsetMs) && offsetMs >= 0 && offsetMs < 600_000;
      return {
        matched: true,
        source: 'netease-afp',
        neteaseId: String(song.id || ''),
        title: String(song.name).trim(),
        artist: (song.artists || []).map(a => a.name).filter(Boolean).join(' / '),
        album: String(song.album?.name || ''),
        coverUrl: String(song.album?.picUrl || ''),
        offsetSec: validOffset ? Number((offsetMs / 1000).toFixed(3)) : null,
      };
    } catch {
      return { matched: false };
    }
  }

  function brainConfig() {
    const cfg = getConfig()?.musicBrain || {};
    const geminiKey = String(cfg.geminiApiKey || process.env.UNDEF_GEMINI_API_KEY || process.env.GEMINI_API_KEY || '').trim();
    const openaiKey = String(cfg.openaiApiKey || process.env.UNDEF_AUDIO_API_KEY || process.env.DASHSCOPE_API_KEY || '').trim();
    const acrHost = String(cfg.acrHost || process.env.ACR_HOST || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    const acrAccessKey = String(cfg.acrAccessKey || process.env.ACR_ACCESS_KEY || '').trim();
    const acrAccessSecret = String(cfg.acrAccessSecret || process.env.ACR_ACCESS_SECRET || '').trim();
    return {
      enabled: cfg.enabled !== false,
      provider: cfg.provider || 'auto',
      agyModel: String(cfg.agyModel || 'gemini-helium-low').trim() || 'gemini-helium-low',
      geminiApiKey: geminiKey,
      geminiBaseUrl: String(cfg.geminiBaseUrl || 'https://generativelanguage.googleapis.com').replace(/\/+$/, ''),
      geminiModel: String(cfg.geminiModel || 'gemini-2.5-flash').trim(),
      openaiApiKey: openaiKey,
      openaiBaseUrl: String(cfg.openaiBaseUrl || 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(/\/+$/, ''),
      openaiModel: String(cfg.openaiModel || 'qwen-omni-turbo').trim(),
      acrHost,
      acrAccessKey,
      acrAccessSecret,
    };
  }

  function activeAudioProvider(cfg = brainConfig()) {
    if (!cfg.enabled) return '';
    if (cfg.provider === 'agy') return agyBin ? 'agy' : '';
    if (cfg.provider === 'gemini') return cfg.geminiApiKey ? 'gemini' : (agyBin ? 'agy' : '');
    if (cfg.provider === 'openai') return cfg.openaiApiKey ? 'openai' : (agyBin ? 'agy' : '');
    if (cfg.geminiApiKey) return 'gemini';
    if (cfg.openaiApiKey) return 'openai';
    if (agyBin) return 'agy';
    return '';
  }

  // Ear 4 (Zero-Key): Pre-warmed Antigravity CLI with lightweight Gemini Helium (Low)
  async function identifyWithAgyCli(int16Samples, { hint = '' } = {}) {
    if (mockAgyCli) return mockAgyCli(int16Samples, { hint });
    const cfg = brainConfig();
    if (closed || !cfg.enabled || !agyBin || agyInflight) return { matched: false };
    if (!int16Samples || int16Samples.length < 16000 * 2) return { matched: false };

    agyInflight = true;
    const clipSamples = int16Samples.length > 16000 * 3.5
      ? int16Samples.subarray(int16Samples.length - 16000 * 3.5)
      : int16Samples;
    const wavPath = join(agyBrainDir, `clip-${randomUUID().slice(0, 8)}.wav`);
    let w = null;
    try {
      await mkdir(agyBrainDir, { recursive: true });
      await writeFile(wavPath, encodeWav16k(clipSamples));
      w = spawnWarmAgyWorker(cfg.agyModel);
      if (!w) return { matched: false };
      const ok = await w.readyPromise;
      if (!ok || closed || w.proc.exitCode !== null) return { matched: false };
      w.touchIdle();

      const prompt = [
        `[UNDEF_MUSIC_BRAIN] Call read_file on ${wavPath} and listen carefully to the audio clip (studio, live concert, piano/guitar cover, remix, or humming).`,
        hint ? `Optional context hint (may be partial/empty): ${hint.slice(0, 120)}` : '',
        'Reply ONLY strict raw JSON (no markdown, no explanation):',
        '{"isMusic":true,"title":"exact song title without brackets","artist":"original artist","currentLine":"exact lyric line sung near the end or empty string","confidence":0.0}',
        'If pure speech with no song, return {"isMusic":false,"title":"","artist":"","currentLine":"","confidence":0}.',
      ].filter(Boolean).join('\n');

      const result = await new Promise(resolve => {
        const timer = setTimeout(() => {
          if (w.pending) w.pending = null;
          resolve(null);
        }, 18_000);
        timer.unref?.();
        w.pending = { resolve, timer };
        try {
          w.proc.stdin.write(JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n');
        } catch {
          clearTimeout(timer);
          w.pending = null;
          resolve(null);
        }
      });

      const parsed = parseJsonLoose(result?.response || '');
      if (!parsed?.isMusic || !parsed.title || Number(parsed.confidence || 0) < 0.55) {
        return { matched: false };
      }
      return {
        matched: true,
        source: `agy:${cfg.agyModel}`,
        title: String(parsed.title).replace(/[《》「」【】]/g, '').trim(),
        artist: String(parsed.artist || '').trim(),
        currentLine: String(parsed.currentLine || '').trim(),
        confidence: Number(parsed.confidence || 0.8),
      };
    } catch {
      return { matched: false };
    } finally {
      agyInflight = false;
      unlink(wavPath).catch(() => {});
      // Recycle after 1 audio turn & silently pre-warm a clean next worker in background
      // so every song gets a fast ~6s Turn-1 response with zero audio context bloat!
      if (w) {
        killAgyWorker(w);
        if (!closed && activeAudioProvider() === 'agy') {
          setTimeout(() => { if (!closed && !agyWorker) spawnWarmAgyWorker(brainConfig().agyModel); }, 250).unref?.();
        }
      }
    }
  }

  // Ear 4A: Multimodal Audio AI (Direct Gemini / Qwen-Omni API or Zero-Key Antigravity CLI Helium)
  async function identifyWithAudioAi(int16Samples, { hint = '' } = {}) {
    if (mockAudioAi) return mockAudioAi(int16Samples, { hint });
    const cfg = brainConfig();
    const active = activeAudioProvider(cfg);
    if (!active) return { matched: false };
    if (active === 'agy') return identifyWithAgyCli(int16Samples, { hint });
    const useGemini = active === 'gemini';
    if (!int16Samples || int16Samples.length < 16000 * 2) return { matched: false };

    const wavBase64 = encodeWav16k(int16Samples).toString('base64');
    const prompt = hint ? `${AUDIO_AI_PROMPT}\nContext hint (may be partial/empty): ${hint.slice(0, 120)}` : AUDIO_AI_PROMPT;

    try {
      let rawText = '';
      if (useGemini) {
        const url = `${cfg.geminiBaseUrl}/v1beta/models/${encodeURIComponent(cfg.geminiModel)}:generateContent?key=${encodeURIComponent(cfg.geminiApiKey)}`;
        const res = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{
              parts: [
                { text: prompt },
                { inlineData: { mimeType: 'audio/wav', data: wavBase64 } },
              ],
            }],
            generationConfig: { temperature: 0.1, maxOutputTokens: 180, responseMimeType: 'application/json' },
          }),
          signal: AbortSignal.timeout(7000),
        });
        if (!res.ok) return { matched: false };
        const json = await res.json();
        rawText = json?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
      } else {
        const url = `${cfg.openaiBaseUrl}/chat/completions`;
        const res = await fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cfg.openaiApiKey}`,
          },
          body: JSON.stringify({
            model: cfg.openaiModel,
            temperature: 0.1,
            max_tokens: 180,
            messages: [{
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                { type: 'input_audio', input_audio: { data: wavBase64, format: 'wav' } },
              ],
            }],
          }),
          signal: AbortSignal.timeout(7000),
        });
        if (!res.ok) return { matched: false };
        const json = await res.json();
        rawText = json?.choices?.[0]?.message?.content || '';
      }

      const parsed = parseJsonLoose(rawText);
      if (!parsed?.isMusic || !parsed.title || Number(parsed.confidence || 0) < 0.55) {
        return { matched: false };
      }
      return {
        matched: true,
        source: useGemini ? 'audio-ai:gemini' : 'audio-ai:openai',
        title: String(parsed.title).replace(/[《》「」【】]/g, '').trim(),
        artist: String(parsed.artist || '').trim(),
        currentLine: String(parsed.currentLine || '').trim(),
        confidence: Number(parsed.confidence || 0.7),
      };
    } catch {
      return { matched: false };
    }
  }

  // Ear 4B: ACRCloud Music + Humming + Live Recognition (HMAC-SHA1 signed multipart)
  async function identifyWithAcrCloud(int16Samples) {
    if (mockAcrCloud) return mockAcrCloud(int16Samples);
    const cfg = brainConfig();
    if (!cfg.enabled || !cfg.acrHost || !cfg.acrAccessKey || !cfg.acrAccessSecret) return { matched: false };
    if (!int16Samples || int16Samples.length < 16000 * 2.5) return { matched: false };

    try {
      const wav = encodeWav16k(int16Samples);
      const timestamp = String(Math.floor(Date.now() / 1000));
      const strToSign = ['POST', '/v1/identify', cfg.acrAccessKey, 'audio', '1', timestamp].join('\n');
      const signature = createHmac('sha1', cfg.acrAccessSecret).update(strToSign).digest('base64');

      const form = new FormData();
      form.append('sample', new Blob([wav], { type: 'audio/wav' }), 'sample.wav');
      form.append('sample_bytes', String(wav.length));
      form.append('access_key', cfg.acrAccessKey);
      form.append('data_type', 'audio');
      form.append('signature_version', '1');
      form.append('signature', signature);
      form.append('timestamp', timestamp);

      const res = await fetchImpl(`https://${cfg.acrHost}/v1/identify`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(5500),
      });
      if (!res.ok) return { matched: false };
      const json = await res.json();
      if (json?.status?.code !== 0) return { matched: false };

      const music = json?.metadata?.music?.[0];
      if (music?.title) {
        return {
          matched: true,
          source: 'acrcloud',
          title: String(music.title).trim(),
          artist: (music.artists || []).map(a => a.name).filter(Boolean).join(' / '),
          album: String(music.album?.name || ''),
          offsetSec: Number.isFinite(Number(music.play_offset_ms)) ? Number(music.play_offset_ms) / 1000 : null,
        };
      }
      const hum = json?.metadata?.humming?.[0];
      if (hum?.title && Number(hum.score || 0) >= 0.45) {
        return {
          matched: true,
          source: 'acrcloud-humming',
          title: String(hum.title).trim(),
          artist: (hum.artists || []).map(a => a.name).filter(Boolean).join(' / '),
          album: String(hum.album?.name || ''),
          offsetSec: null, // Humming match gives song identity; Pinyin/Zipformer locks live vocal line!
        };
      }
      return { matched: false };
    } catch {
      return { matched: false };
    }
  }

  function warmup() {
    if (closed || mockAgyCli) return false;
    const cfg = brainConfig();
    if (activeAudioProvider(cfg) === 'agy') {
      spawnWarmAgyWorker(cfg.agyModel);
      return true;
    }
    return false;
  }

  function close() {
    closed = true;
    killAgyWorker();
  }

  function status() {
    const cfg = brainConfig();
    const provider = activeAudioProvider(cfg);
    return {
      afpInstalled: isAfpInstalled(),
      afpInstalling: Boolean(afpInstalling),
      agyCliAvailable: Boolean(agyBin),
      agyModel: cfg.agyModel,
      agyWarm: Boolean(agyWorker?.ready && agyWorker.proc.exitCode === null),
      audioAiConfigured: Boolean(provider),
      audioAiProvider: provider,
      acrCloudConfigured: Boolean(cfg.enabled && cfg.acrHost && cfg.acrAccessKey && cfg.acrAccessSecret),
    };
  }

  return {
    isAfpInstalled,
    installAfp,
    recognizeNeteaseAfp,
    identifyWithAgyCli,
    identifyWithAudioAi,
    identifyWithAcrCloud,
    warmup,
    close,
    status,
  };
}
