import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from '../index.mjs';
import { decodeSignature, encodeSignature, generateSignature } from '../adapters/shazam-fp.mjs';
import { cleanAsrText, fuzzySnapToLrc } from '../adapters/asr-engine.mjs';
import { alignRollingTextToLrc, extractSongFromBrowserContext, toPinyin } from '../adapters/pinyin-align.mjs';
import { extractSongFromTitle, findLyricIndex, isVideoMedia, parseLrc } from '../adapters/video-lyrics.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const plugin = readFileSync(new URL('../../integrations/nodelane-island/weidingyi_video_lyrics.lua', import.meta.url), 'utf8');
const suite = 'server/tests/video-lyrics-runtime.lua';
const library = 'desktop/src-tauri/engines/island/lua51.dll';

test('Shazam signature encode/decode round-trip and FFT peak extraction on synthetic audio', () => {
  const manual = encodeSignature({
    sampleRateHz: 16000,
    numberSamples: 48000,
    bands: [
      [{ pass: 1, mag: 1200, bin: 2560 }, { pass: 310, mag: 1500, bin: 2624 }],
      [{ pass: 4, mag: 1800, bin: 6400 }],
      [],
      [{ pass: 12, mag: 900, bin: 32000 }],
    ],
  });
  const decoded = decodeSignature(manual);
  assert.equal(decoded.sampleRateHz, 16000);
  assert.equal(decoded.numberSamples, 48000);
  assert.equal(decoded.bands[0].length, 2);
  assert.equal(decoded.bands[0][1].pass, 310);
  assert.equal(decoded.bands[3][0].bin, 32000);

  // Generate 3s of rich multi-tone 16kHz PCM so multiple frequency bands produce peaks
  const samples = new Int16Array(16000 * 3);
  const freqs = [440, 880, 1760, 2600, 4100];
  for (let i = 0; i < samples.length; i++) {
    let v = 0;
    const env = 0.5 + 0.5 * Math.sin((2 * Math.PI * i) / 4000);
    for (const f of freqs) v += Math.sin((2 * Math.PI * f * i) / 16000) * 0.16 * env;
    samples[i] = Math.round(v * 32000);
  }
  const sig = generateSignature(samples);
  assert.ok(sig.uri.startsWith('data:audio/vnd.shazam.sig;base64,'));
  assert.equal(sig.samplems, 3000);
  assert.ok(sig.peakCount > 0);
  const round = decodeSignature(sig.uri);
  assert.equal(round.sampleRateHz, 16000);
  assert.equal(round.numberSamples, samples.length);
});

test('Video lyrics helpers classify video vs native music and parse bilingual LRC accurately', () => {
  assert.equal(isVideoMedia({ available: true, title: '抖音精选电脑版 - 抖音旗下优质视频平台', artist: '', appId: 'MSEdge' }), true);
  assert.equal(isVideoMedia({ available: true, title: '周杰伦 晴天 - 哔哩哔哩', artist: 'UP主', appId: 'Chrome' }), true);
  assert.equal(isVideoMedia({ available: true, title: '晴天', artist: '周杰伦', appId: 'cloudmusic.exe' }), false);
  assert.equal(isVideoMedia({ available: true, title: 'Shape of You', artist: 'Ed Sheeran', appId: 'Spotify.exe' }), false);

  assert.deepEqual(extractSongFromTitle('《起风了》买辣椒也用券 - 哔哩哔哩'), { title: '起风了', artist: '买辣椒也用券' });
  assert.deepEqual(extractSongFromTitle('周杰伦 - 晴天 (官方MV) - YouTube'), { artist: '周杰伦', title: '晴天' });
  assert.equal(extractSongFromTitle('抖音精选电脑版 - 抖音旗下优质视频平台'), null);

  const lrc = '[00:05.00]第一句\n[00:10.50]第二句\n[00:15.00]第三句';
  const trans = '[00:10.60]Second line';
  const lines = parseLrc(lrc, trans);
  assert.equal(lines.length, 3);
  assert.equal(lines[1].translation, 'Second line');
  assert.equal(findLyricIndex(lines, 4.9), -1);
  assert.equal(findLyricIndex(lines, 5.0), 0);
  assert.equal(findLyricIndex(lines, 12.2), 1);
  assert.equal(findLyricIndex(lines, 99), 2);
});

test('Hub video-lyrics endpoints sync recognized song offset, nudge timing, and fall back to Live Captions', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'undef-vlyrics-'));
  let nowPlaying = {
    available: true, playing: true, title: '抖音精选电脑版 - 抖音旗下优质视频平台',
    artist: '', appId: 'MSEdge', positionSec: 3, durationSec: 65, volume: 50,
  };
  let captionState = { ok: true, running: false, text: '' };
  let shouldMatch = true;

  const mockWorker = {
    async capture() {
      const pcm = Buffer.alloc(16000 * 2);
      return { ok: true, startedAt: Date.now() - 1000, endedAt: Date.now(), sampleRate: 16000, samples: 16000, rms: 0.25, pcmBase64: pcm.toString('base64') };
    },
    async readLiveCaptions() { return captionState; },
    async controlLiveCaptions(action) {
      captionState = action === 'start'
        ? { ok: true, running: true, text: '欢迎观看今天的演示视频' }
        : { ok: true, running: false, text: '' };
      return { ok: true, running: captionState.running };
    },
    close() {},
  };

  const server = createServer({
    dataDir: dir, codexHome: dir, antigravityHome: dir, asrDir: join(dir, 'empty-asr'), background: false,
    mockMedia: { nowPlaying: () => nowPlaying, control: async () => ({ ok: true }) },
    mockAudioWorker: mockWorker,
    mockRecognize: async () => shouldMatch
      ? { matched: true, title: '测试歌曲', artist: '测试歌手', offsetSec: 10.0 }
      : { matched: false },
    mockFetchLyrics: async () => ({
      source: 'netease',
      lines: [
        { time: 5, text: '前奏之后第一句' },
        { time: 10, text: '副歌高潮这一句', translation: 'Chorus line' },
        { time: 16, text: '尾声下一句' },
      ],
    }),
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';

  // 1. Manual recognize syncs lyrics at ~11s (10s offset + 1s elapsed)
  const rec = await (await fetch(base + 'media/video-lyrics/recognize', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  })).json();
  assert.equal(rec.active, true);
  assert.equal(rec.mode, 'lyrics');
  assert.equal(rec.track.title, '测试歌曲');
  assert.equal(rec.currentLine, '副歌高潮这一句');
  assert.equal(rec.currentTranslation, 'Chorus line');

  // 2. Nudge offset +6s jumps to next line
  const cfg = await (await fetch(base + 'media/video-lyrics/config', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nudgeSec: 6.0 }),
  })).json();
  assert.equal(cfg.offsetDeltaSec, 6);
  const afterNudge = await (await fetch(base + 'media/video-lyrics')).json();
  assert.equal(afterNudge.currentLine, '尾声下一句');

  // 3. Unmatched speech video falls back to Win11 Live Captions when started
  shouldMatch = false;
  await fetch(base + 'media/video-lyrics/captions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'start' }),
  });
  const unmatched = await (await fetch(base + 'media/video-lyrics/recognize', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  })).json();
  assert.equal(unmatched.mode, 'captions');
  assert.equal(unmatched.caption, '欢迎观看今天的演示视频');

  // 4. Native music player yields cleanly so p-media owns it (invalidate 2s media cache via control)
  nowPlaying = { available: true, playing: true, title: '晴天', artist: '周杰伦', appId: 'cloudmusic.exe', positionSec: 20, durationSec: 269, volume: 50 };
  await fetch(base + 'media/control', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'play_pause' }),
  });
  const yielded = await (await fetch(base + 'media/video-lyrics')).json();
  assert.equal(yielded.active, false);
  assert.equal(yielded.mode, 'idle');
});

test('Video lyrics Island plugin declares valid v1 headers, settings, and runs cleanly in LuaJIT', t => {
  assert.match(plugin, /^@id\s+undef-video-lyrics\r?$/m);
  assert.match(plugin, /^@api\s+1\r?$/m);
  assert.match(plugin, /^@version\s+0\.5\.6\r?$/m);
  assert.match(plugin, /^@min_host\s+0\.4\.15\r?$/m);
  assert.doesNotMatch(plugin, /\b(?:loadstring|dofile|loadfile)\s*\(/);
  for (const key of ['accent', 'auto_recognize', 'compact_lyrics', 'show_translation']) {
    assert.ok(plugin.includes('[' + key + ']'), `Missing setting [${key}]`);
  }

  const dllRunner = `
from ctypes import CDLL, c_char_p, c_int, c_void_p
from pathlib import Path
import sys
lib = CDLL(str(Path(sys.argv[1]).resolve(strict=True)))
def bind(name, result, *args):
    fn = getattr(lib, name); fn.restype, fn.argtypes = result, args; return fn
state = bind("luaL_newstate", c_void_p)()
try:
    bind("luaL_openlibs", None, c_void_p)(state)
    if bind("luaL_loadfile", c_int, c_void_p, c_char_p)(state, sys.argv[2].encode()) or bind("lua_pcall", c_int, c_void_p, c_int, c_int, c_int)(state, 0, 0, 0):
        sys.exit((bind("lua_tolstring", c_char_p, c_void_p, c_int, c_void_p)(state, -1, None) or b"Lua error").decode(errors="replace"))
finally:
    bind("lua_close", None, c_void_p)(state)
`;
  const staged = process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true'
    && existsSync(new URL('../../' + library, import.meta.url));
  const commands = staged
    ? [['python', '-I', '-c', dllRunner, library, suite]]
    : [['luajit', suite], ['texluajit', suite]];
  for (const [bin, ...args] of commands) {
    const result = spawnSync(bin, args, { cwd: root, windowsHide: true, timeout: 10_000, encoding: 'utf8' });
    if (!staged && result.error?.code === 'ENOENT') continue;
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /video-lyrics runtime ok/);
    return;
  }
  t.skip('Install luajit or texluajit to run the video-lyrics Lua harness');
});

test('Live-concert SenseVoice ASR fallback snaps noisy singing onto official NetEase LRC lines', async t => {
  assert.equal(cleanAsrText('<|zh|><|NEUTRAL|> 窗外摇曳着紫色的风铃，'), '窗外摇曳着紫色的风铃');
  assert.equal(cleanAsrText('嗯'), '');
  const lrc = [
    { time: 10, text: '窗外摇曳着紫色的风铃' },
    { time: 15, text: '像你清脆在耳边的声音' },
  ];
  const snap = fuzzySnapToLrc('窗外摇曳着紫色风铃', lrc, -1);
  assert.ok(snap && snap.index === 0 && snap.line.text === '窗外摇曳着紫色的风铃');

  const dir = await mkdtemp(join(tmpdir(), 'undef-asr-live-'));
  const server = createServer({
    dataDir: dir, codexHome: dir, antigravityHome: dir, background: false,
    mockMedia: {
      nowPlaying: () => ({ available: true, playing: true, title: '抖音精选电脑版', artist: '', appId: 'MSEdge', positionSec: 31, durationSec: 109, volume: 60 }),
      control: async () => ({ ok: true }),
    },
    mockAudioWorker: {
      async capture() {
        return { ok: true, startedAt: Date.now() - 500, endedAt: Date.now(), sampleRate: 16000, samples: 16000, rms: 0.22, pcmBase64: Buffer.alloc(32000).toString('base64') };
      },
      async readLiveCaptions() { return { ok: true, running: false, text: '' }; },
      async controlLiveCaptions() { return { ok: true, running: false }; },
      close() {},
    },
    mockRecognize: async () => ({ matched: false }), // Live concert not matched by studio Shazam
    mockTranscribe: async () => '窗外摇曳着紫色风铃',
    mockLyricSearch: async () => ({ neteaseId: '165405', title: '巴赫旧约', artist: '汪苏泷' }),
    mockFetchLyrics: async () => ({ source: 'netease', lines: lrc }),
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';

  const rec = await (await fetch(base + 'media/video-lyrics/recognize', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  })).json();
  assert.equal(rec.active, true);
  assert.equal(rec.mode, 'asr');
  // Allow background NetEase lyric-snap promise to settle
  await new Promise(r => setTimeout(r, 80));
  const after = await (await fetch(base + 'media/video-lyrics')).json();
  assert.equal(after.track?.title, '巴赫旧约');
  assert.equal(after.currentLine, '窗外摇曳着紫色的风铃');
});

test('Pinyin aligner & browser context extractor handle real Douyin concerts and reject garbled noise', () => {
  assert.equal(toPinyin('不是变成了缠绵'), 'bu shi bian cheng le chan mian');
  assert.equal(toPinyin('埋葬冬天'), 'mai zang dong tian');

  const c1 = extractSongFromBrowserContext({
    site: 'douyin',
    desc: '有种朝圣感的《曙光》 #汪苏泷 #汪苏泷明日世界 #汪苏泷杭州演唱会 day5',
    author: '@蚊子下鸡蛋',
  });
  assert.deepEqual({ title: c1.title, artist: c1.artist, live: c1.isLiveOrCover }, { title: '曙光', artist: '汪苏泷', live: true });

  const c2 = extractSongFromBrowserContext({
    site: 'douyin',
    desc: '钢琴版《巴赫旧约》 ❤️\n窗外摇曳着紫色的风铃 像你清脆在耳边的声音@汪苏泷 #汪苏泷演唱会 #巴赫旧约',
    author: '@Silence时空涟漪',
  });
  assert.deepEqual({ title: c2.title, artist: c2.artist, live: c2.isLiveOrCover }, { title: '巴赫旧约', artist: '汪苏泷', live: true });

  const c3 = extractSongFromBrowserContext({
    site: 'douyin',
    desc: '天冷了 适合听《埋葬冬天》 #汪苏泷 #我的追星现场 #汪苏泷明日世界 #汪苏泷青岛 #埋葬冬天',
    author: '@栗栗不好惹',
  });
  assert.deepEqual({ title: c3.title, artist: c3.artist, live: c3.isLiveOrCover }, { title: '埋葬冬天', artist: '汪苏泷', live: true });

  const mv = extractSongFromBrowserContext({
    site: 'bilibili',
    title: '【4K】周杰伦《晴天》官方MV - 哔哩哔哩',
  });
  assert.deepEqual({ title: mv.title, artist: mv.artist, live: mv.isLiveOrCover }, { title: '晴天', artist: '周杰伦', live: false });
  assert.equal(extractSongFromBrowserContext({ site: 'douyin', title: '抖音-记录美好生活', desc: '' }), null);

  // Medley detection: extracts BOTH 《淘汰》 and 《简单爱》 from concert description
  const medley = extractSongFromBrowserContext({
    site: 'douyin',
    desc: '江苏卫视跨年演唱会周杰伦陈奕迅合唱《淘汰》《简单爱》 #周杰伦 #陈奕迅 #淘汰 #简单爱',
  });
  assert.equal(medley.title, '淘汰');
  assert.deepEqual(medley.extraTitles, ['简单爱']);
  assert.equal(medley.isLiveOrCover, true);

  // Multi-clause NetEase LRC line ("还记得那一年 牵你手逛海边") locks when first half is sung
  const clauseLrc = [
    { time: 36.38, text: '还记得那一年 牵你手逛海边' },
    { time: 42.10, text: '冰激凌还没融化完' },
  ];
  const halfHit = alignRollingTextToLrc('还记得那一年', clauseLrc, -1);
  assert.ok(halfHit && halfHit.index === 0 && halfHit.score >= 0.85 && halfHit.completion <= 0.6);

  const lrc = [
    { time: 0, text: '作词 : 汪苏泷' },
    { time: 20, text: '天冷了雪花飘落在窗前' },
    { time: 25, text: '不是变成了缠绵' },
    { time: 30, text: '就让我埋葬整个冬天' },
  ];
  // Real concert homophone error "不是变成了上面" locks cleanly onto official "不是变成了缠绵"
  const hit = alignRollingTextToLrc('天冷了雪花飘落不是变成了上面', lrc, 1);
  assert.ok(hit && hit.index === 2 && hit.line.text === '不是变成了缠绵' && hit.score >= 0.85);
  // Short or garbled concert noise MUST be rejected (never falsely displayed!)
  assert.equal(alignRollingTextToLrc('上面', lrc, 2), null);
  assert.equal(alignRollingTextToLrc('回滴血曾与', lrc, 2), null);
});

test('Browser companion extension syncs Douyin live concert via Pinyin lock, MV via clock, CC via DOM, and enforces CORS scope', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'undef-browser-ext-'));
  let streamCb = null;
  let streamStopped = false;
  let mockAsrOutput = '不是变成了上面';

  const mockWorker = {
    async capture() {
      return { ok: true, startedAt: Date.now() - 800, endedAt: Date.now(), sampleRate: 16000, samples: 12800, rms: 0.2, pcmBase64: Buffer.alloc(25600).toString('base64') };
    },
    async startStream(_chunkMs, onChunk) {
      streamCb = onChunk;
      streamStopped = false;
      return { ok: true, streaming: true };
    },
    async stopStream() {
      streamCb = null;
      streamStopped = true;
      return { ok: true, streaming: false };
    },
    async readLiveCaptions() { return { ok: true, running: false, text: '' }; },
    async controlLiveCaptions() { return { ok: true, running: false }; },
    close() {},
  };

  const server = createServer({
    dataDir: dir, codexHome: dir, antigravityHome: dir, background: false,
    mockMedia: { nowPlaying: () => ({ available: false }), control: async () => ({ ok: true }) },
    mockAudioWorker: mockWorker,
    mockRecognize: async () => ({ matched: false }),
    mockTranscribe: async () => mockAsrOutput,
    mockFetchLyrics: async (title) => ({
      source: 'netease',
      lines: title === '晴天'
        ? [{ time: 10, text: '故事的小黄花' }, { time: 20, text: '从出生那年就飘着' }, { time: 265, text: '刮风这天我试过握着你手' }]
        : [{ time: 18, text: '天冷了雪花飘落在窗前' }, { time: 25, text: '不是变成了缠绵' }, { time: 30, text: '就让我埋葬整个冬天' }],
    }),
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const extOrigin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

  // 1. Extension Origin is strictly blocked on sensitive routes (/api/config)
  const blocked = await fetch(base + 'config', { headers: { Origin: extOrigin } });
  assert.equal(blocked.status, 403);

  // 2. OPTIONS preflight succeeds on /api/media/video-lyrics/context for extension Origin
  const preflight = await fetch(base + 'media/video-lyrics/context', {
    method: 'OPTIONS',
    headers: { Origin: extOrigin, 'Sec-Fetch-Site': 'cross-site' },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), extOrigin);

  // 3. Douyin live concert POST loads official LRC immediately (anchored=false, zero garbled line!)
  const douyinRes = await fetch(base + 'media/video-lyrics/context', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: extOrigin, 'Sec-Fetch-Site': 'cross-site' },
    body: JSON.stringify({
      site: 'douyin',
      url: 'https://www.douyin.com/jingxuan?modal_id=7700908217732671423',
      desc: '天冷了 适合听《埋葬冬天》 #汪苏泷 #我的追星现场 #埋葬冬天',
      currentTime: 27, duration: 98, playing: true,
    }),
  });
  assert.equal(douyinRes.status, 200);
  const douyinState = await douyinRes.json();
  assert.equal(douyinState.mode, 'lyrics');
  assert.equal(douyinState.syncStrategy, 'pinyin-live');
  assert.equal(douyinState.track.title, '埋葬冬天');
  assert.equal(douyinState.track.artist, '汪苏泷');
  assert.equal(douyinState.anchored, false);
  assert.equal(douyinState.currentLine, ''); // Never displays wrong offset or garbled ASR before lock!
  assert.ok(typeof streamCb === 'function');

  // 4. Push 2 x 500ms streaming chunks (1.0s rolling buffer) -> Pinyin aligns "不是变成了上面" -> official "不是变成了缠绵"!
  const chunkBuf = Buffer.alloc(8000 * 2).toString('base64');
  const now = Date.now();
  streamCb({ ok: true, startedAt: now - 1000, endedAt: now - 500, rms: 0.22, pcmBase64: chunkBuf });
  streamCb({ ok: true, startedAt: now - 500, endedAt: now, rms: 0.24, pcmBase64: chunkBuf });
  await new Promise(r => setTimeout(r, 80));
  const locked = await (await fetch(base + 'media/video-lyrics')).json();
  assert.equal(locked.anchored, true);
  // With zero-lag physics, completion of line 1 ("不是变成了缠绵", 25s..30s) anchors smoothly near end of line 1
  assert.ok(['不是变成了缠绵', '就让我埋葬整个冬天'].includes(locked.currentLine));

  // 5. Full studio MV on Bilibili uses exact browser-clock sync (stops WASAPI stream!)
  const mvState = await (await fetch(base + 'media/video-lyrics/context', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: extOrigin },
    body: JSON.stringify({
      site: 'bilibili',
      url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      title: '周杰伦《晴天》官方MV - 哔哩哔哩',
      currentTime: 22.5, duration: 269, playing: true,
    }),
  })).json();
  assert.equal(mvState.mode, 'lyrics');
  assert.equal(mvState.syncStrategy, 'browser-clock');
  assert.equal(mvState.anchored, true);
  assert.equal(mvState.currentLine, '从出生那年就飘着');
  assert.equal(streamStopped, true);

  // 6. Native verbatim CC subtitle on YouTube / Bilibili switches immediately to captions mode
  const ccState = await (await fetch(base + 'media/video-lyrics/context', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: extOrigin },
    body: JSON.stringify({
      site: 'youtube',
      url: 'https://www.youtube.com/watch?v=demo123',
      title: 'Tech Talk Episode 1 - YouTube',
      captionText: '欢迎来到今天的视频演示',
      currentTime: 12, duration: 600, playing: true,
    }),
  })).json();
  assert.equal(ccState.mode, 'captions');
  assert.equal(ccState.syncStrategy, 'browser-cc');
  assert.equal(ccState.caption, '欢迎来到今天的视频演示');

  // 7. Manual song selection override from popup loads official LRC immediately
  const manualState = await (await fetch(base + 'media/video-lyrics/select-song', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: extOrigin },
    body: JSON.stringify({ title: '埋葬冬天', artist: '汪苏泷', liveMode: true }),
  })).json();
  assert.equal(manualState.mode, 'lyrics');
  assert.equal(manualState.track.title, '埋葬冬天');
  assert.equal(manualState.totalLines, 3);
});
