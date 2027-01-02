import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createServer } from '../index.mjs';
import { decodeSignature, encodeSignature, generateSignature } from '../adapters/shazam-fp.mjs';
import { cleanAsrText, fuzzySnapToLrc, searchSongByLyric } from '../adapters/asr-engine.mjs';
import { alignRollingTextToLrc, extractSongFromBrowserContext, toPinyin } from '../adapters/pinyin-align.mjs';
import { createVideoLyricsAdapter, extractSongFromTitle, findLyricIndex, isVideoMedia, parseLrc } from '../adapters/video-lyrics.mjs';
import { createMusicBrain, encodeWav16k } from '../adapters/music-brain.mjs';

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

  // Douyin concert chapter bar ("第1章：发如雪", "第4章：龙拳+双截棍") and single-hashtag + concert-artist fallback
  const ch1 = extractSongFromBrowserContext({
    site: 'douyin',
    chapterTitle: '第1章：发如雪',
    desc: '周杰伦2026时光机广州演唱会完整版 #周杰伦广州演唱会 #演出现场 #发如雪',
  });
  assert.deepEqual({ title: ch1.title, artist: ch1.artist, via: ch1.via }, { title: '发如雪', artist: '周杰伦', via: 'chapter' });

  const ch4 = extractSongFromBrowserContext({
    site: 'douyin',
    chapterTitle: '第4章：龙拳+双截棍',
    desc: '#周杰伦广州演唱会 #演出现场',
  });
  assert.equal(ch4.title, '龙拳');
  assert.deepEqual(ch4.extraTitles, ['双截棍']);
  assert.equal(ch4.artist, '周杰伦');

  const singleHash = extractSongFromBrowserContext({
    site: 'douyin',
    desc: '周杰伦2026时光机广州演唱会完整版 #周杰伦广州演唱会 #演出现场 #发如雪',
  });
  assert.deepEqual({ title: singleHash.title, artist: singleHash.artist, via: singleHash.via }, { title: '发如雪', artist: '周杰伦', via: 'hashtag' });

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

const duet = '江苏卫视跨年演唱会周杰伦陈奕迅合唱《淘汰》《简单爱》 #周杰伦 #陈奕迅 #淘汰 #简单爱';
const verse = ['我说了所有的谎', '你全都相信', '纸船飘过旧码头', '围巾挂在窗户边'];
const second = ['想看你在我胸口睡着', '简单的我爱你', '山谷风吹过麦田', '屋顶开出蓝色花'];
const timed = texts => texts.map((text, i) => ({ text, time: 2 + 3 * i }));
const lyrics = texts => ({ source: 'qq', lines: timed(texts) });
const flush = () => new Promise(resolve => setImmediate(resolve));

test('Quoted titles, artist lists, music bars and hashtag hints survive generic page chrome', () => {
  const extract = (desc, musicTitle = '', title = '抖音-记录美好生活') =>
    extractSongFromBrowserContext({ site: 'douyin', title, desc, musicTitle });
  assert.deepEqual(extract(duet).artists, ['周杰伦', '陈奕迅']);
  assert.deepEqual(extract('【官方】【4K】【现场】周杰伦「晴天」【简单爱】').extraTitles, ['简单爱']);
  assert.equal(extract('【4K】周杰伦【简单爱】').artist, '周杰伦');
  assert.equal(extract('【现场】【官方】', '♫ 简单爱 - 周杰伦').title, '简单爱');
  assert.equal(extract('', '♫ @用户创作的原声'), null);
  assert.equal(extract('', '原声', '抖音精选电脑版 - 抖音旗下优质视频平台'), null);
  assert.equal(extract('#周杰伦 #简单爱').confidence, 'low');
  assert.equal(extract('#周杰伦 #简单爱').title, '简单爱');
  assert.equal(extract('', '', '【4K】【官方】【现场】'), null);
});

test('Noisy prefix lyric search retries the seven-character suffix on NetEase and QQ', async () => {
  const queries = [];
  const hit = await searchSongByLyric('先把你在我胸口睡着', {
    artistHint: '陈奕迅',
    fetchImpl: async (url, { body }) => {
      if (url.includes('163.com')) {
        const form = new URLSearchParams(body);
        assert.equal(form.get('type'), '1006');
        queries.push(form.get('s'));
        return Response.json({ result: { songs: [] } });
      }
      const { query, search_type } = JSON.parse(body).req.param;
      assert.equal(search_type, 7);
      queries.push(query);
      const list = query === '你在我胸口睡着' ? [{ mid: 'jay', name: '简单爱', singer: [{ name: '周杰伦' }] }] : [];
      return Response.json({ req: { data: { body: { song: { list } } } } });
    },
  });
  assert.deepEqual(queries, ['先把你在我胸口睡着', '先把你在我胸口睡着', '你在我胸口睡着', '你在我胸口睡着']);
  assert.deepEqual([hit.title, hit.artist], ['简单爱', '周杰伦']);
});

test('Provider race filters credits, retries title alone and ranks exact artist above covers', async t => {
  const credits = '[00:00]简单爱 - 周杰伦\n[00:01]作词：甲\n[00:02]作曲 : 乙\n[00:03]编曲：丙';
  assert.deepEqual(parseLrc(credits), []);
  const lrc = second.map((text, i) => `[00:0${i}]${text}`).join('\n');
  const queries = [];
  const fetchImpl = async (url, { body }) => {
    if (url.includes('163.com/api/search')) {
      const s = new URLSearchParams(body).get('s');
      queries.push('ne ' + s);
      const artists = [{ name: '周杰伦' }];
      return Response.json({ result: { songs: [
        { id: 1, name: '简单爱', artists }, { id: 2, name: '无关歌曲', artists },
        { id: 3, name: '简单爱', artists: [{ name: '翻唱者' }] },
      ] } });
    }
    if (url.includes('163.com/api/song')) {
      return Response.json({ lrc: { lyric: url.includes('id=1') ? credits : lrc } });
    }
    if (url.includes('musicu.fcg')) {
      const q = JSON.parse(body).req.param.query;
      queries.push('qq ' + q);
      const list = [{ mid: q.includes(' ') ? 'short' : 'full', name: '简单爱', singer: [{ name: '周杰伦' }] }];
      return Response.json({ req: { data: { body: { song: { list } } } } });
    }
    if (url.includes('c.y.qq.com')) return Response.json({ lyric: url.includes('short') ? lrc.split('\n').slice(0, 3).join('\n') : lrc });
    throw new Error('Unexpected provider');
  };
  const hub = createVideoLyricsAdapter({ fetchImpl, mockAudioWorker: { close() {} } });
  t.after(() => hub.close());
  const s = await hub.ingestBrowserContext({ site: 'douyin', desc: '《简单爱》 #周杰伦', playing: false });
  assert.deepEqual(queries, ['ne 简单爱 周杰伦', 'qq 简单爱 周杰伦', 'ne 简单爱', 'qq 简单爱']);
  assert.deepEqual([s.track.source, s.track.artist, s.totalLines], ['qq', '周杰伦', 4]);
});

// Drive production callbacks at 500 ms cadence with a virtual wall clock.
// No network, sound device, installed model or real-time sleeps required.
function rollingFixture(t, overrides = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100_000 });
  let callback;
  const f = { starts: 0, stops: 0, text: '', decodes: [], searches: [], prints: [] };
  const hub = createVideoLyricsAdapter({
    mockAudioWorker: {
      async startStream(ms, cb) { assert.equal(ms, 500); f.starts++; callback = cb; },
      async stopStream() { f.stops++; },
      close() {},
    },
    mockTranscribe: async samples => { f.decodes.push(samples); return f.text; },
    mockLyricSearch: async () => { f.searches.push(Date.now()); return null; },
    mockRecognize: async () => { f.prints.push(Date.now()); return { matched: false }; },
    mockFetchLyrics: async title => lyrics(title === '简单爱' ? second : verse),
    ...overrides,
  });
  t.after(() => hub.close());
  f.start = (desc = '现场《淘汰》', videoKey = 'a', playing = true) => {
    f.ctx = { videoKey, site: 'douyin', playing, desc, currentTime: 0 };
    return hub.ingestBrowserContext(f.ctx);
  };
  f.feed = async (count, text, value = 1, rms = 0.1) => {
    f.text = text;
    const pcmBase64 = Buffer.alloc(16000, value).toString('base64');
    for (let i = 0; i < count; i++) {
      t.mock.timers.tick(500);
      f.ctx.currentTime += 0.5;
      await hub.ingestBrowserContext(f.ctx);
      callback({ ok: true, startedAt: Date.now() - 500, endedAt: Date.now(), rms, pcmBase64 });
      await flush();
    }
    return hub.getState();
  };
  f.hub = hub;
  return f;
}

test('Duet tries both artists and switches 淘汰 to 简单爱 in the same video', async t => {
  const calls = [];
  const f = rollingFixture(t, { mockFetchLyrics: async (title, artist) => {
    calls.push([title, artist]);
    if (title === '淘汰' && artist !== '陈奕迅') return { lines: timed(['词：甲', '曲：乙', '编曲：丙']) };
    return lyrics(title === '淘汰' ? verse : second);
  } });
  await f.start(duet);
  assert.ok(calls.some(([a, b]) => a === '淘汰' && b === '陈奕迅'));
  const a = await f.feed(2, verse[0]);
  assert.deepEqual([a.track.title, a.track.artist, a.anchored], ['淘汰', '陈奕迅', true]);
  const b = await f.feed(2, second[0]);
  assert.deepEqual([b.track.title, b.track.artist, b.anchored], ['简单爱', '周杰伦', true]);
  assert.equal(f.starts, 1);
});

test('After 4.5 seconds stale, a strong current-song near match loses to a better medley hit', async t => {
  const similar = ['想看你在我胸口睡着', '橘色的海岸线', ...verse.slice(2)];
  const other = ['想看你在我胸口睡觉', ...second.slice(1)];
  const partial = alignRollingTextToLrc(other[0], timed(similar));
  assert.ok(partial.score >= 0.72 && partial.score < 1);
  const f = rollingFixture(t, { mockFetchLyrics: async title => lyrics(title === '淘汰' ? similar : other) });
  await f.start(duet);
  await f.feed(2, similar[1]);
  await f.feed(8, '');
  assert.equal((await f.feed(2, other[0])).track.title, '简单爱');
});

test('Partial lines, completed lines and multi-line windows account for decode time once', async t => {
  const f = rollingFixture(t);
  await f.start();
  const mid = await f.feed(2, '我说了所');
  assert.ok(mid.positionSec > 3.6 && mid.positionSec < 3.9);
  assert.equal(mid.currentLine, verse[0]);
  const end = await f.feed(2, verse[0]);
  assert.equal(end.positionSec, 4.85);
  t.mock.timers.tick(200);
  const next = await f.hub.getState();
  assert.equal(next.positionSec, 5.05);
  assert.equal(next.currentLine, verse[1]);
  const overlap = await f.feed(2, verse[0] + '你全');
  assert.equal(overlap.currentLine, verse[1]);
  assert.ok(overlap.positionSec >= 5.4 && overlap.positionSec < 5.6);
  const suffix = alignRollingTextToLrc('有的谎', timed(verse), 0);
  assert.equal(suffix.completion, 1);
  assert.equal(f.decodes.at(-1).length, 41600);
});

test('WASAPI captures during fetch, trims old audio across warm swipes and stops after 10s paused', async t => {
  const pending = Promise.withResolvers();
  const f = rollingFixture(t, { mockFetchLyrics: async title => title === '淘汰' ? pending.promise : lyrics(second) });
  const loading = f.start();
  assert.equal(f.starts, 1);
  await f.feed(7, verse[0]);
  assert.equal(f.decodes.length, 0);
  pending.resolve(lyrics(verse));
  await loading;
  await flush();
  assert.equal(f.decodes[0].length, 51200);
  assert.equal((await f.hub.getState()).anchored, true);
  await f.start('现场《简单爱》', 'b');
  await f.feed(2, second[0], 2);
  assert.equal(f.starts, 1);
  assert.equal(f.stops, 0);
  assert.equal(f.decodes.at(-1).length, 16000);
  assert.ok(f.decodes.at(-1).every(n => n === 514));
  await f.start('现场《简单爱》', 'b', false);
  t.mock.timers.tick(9999);
  assert.equal(f.stops, 0);
  t.mock.timers.tick(1);
  assert.equal(f.stops, 1);
});

test('A final line expires in silence and an unlisted song is verified, pooled and reversible', async t => {
  const f = rollingFixture(t, { mockLyricSearch: async () => ({ title: '简单爱', artist: '周杰伦' }) });
  await f.start();
  const last = await f.feed(2, verse.at(-1));
  assert.equal(last.currentLine, verse.at(-1));
  const expired = await f.feed(8, '', 0, 0);
  assert.equal(expired.anchored, false);
  assert.equal(expired.currentLine, '');
  const found = await f.feed(14, '先把你在我胸口睡着');
  assert.equal(found.track.title, '简单爱');
  assert.equal(found.anchored, true);
  assert.ok(f.prints.length);
  assert.equal((await f.feed(2, verse[1])).track.title, '淘汰');
});

test('Strong unmatched vocals trigger rediscovery after 8s and unverifiable hits stay hidden', async t => {
  let attempts = 0;
  const f = rollingFixture(t, {
    mockLyricSearch: async () => ({ title: ++attempts === 1 ? '错误候选' : '简单爱' }),
    mockRecognize: async () => ({ matched: true, title: '错误候选', offsetSec: 2 }),
  });
  await f.start();
  const initial = await f.feed(16, second[0]);
  assert.equal(initial.anchored, false);
  assert.equal(attempts, 0);
  const rejected = await f.feed(1, second[0]);
  assert.equal(attempts, 1);
  assert.equal(rejected.track.title, '淘汰');
  assert.equal(rejected.currentLine, '');
  const locked = await f.feed(5, second[0]);
  assert.equal(locked.track.title, '简单爱');
  assert.equal(locked.anchored, true);
});

test('Unsuccessful hashtags do not restart discovery and short garble never reaches the Island', async t => {
  let lookups = 0;
  const f = rollingFixture(t, { mockFetchLyrics: async () => { lookups++; return null; } });
  const initial = await f.start('#周杰伦 #无关标签');
  assert.equal(initial.syncStrategy, 'rolling-discover');
  const state = await f.feed(46, '回滴血曾与');
  assert.equal(state.mode, 'listening');
  assert.equal(state.currentLine, '');
  assert.equal(lookups, 2);
  assert.deepEqual(f.prints, [103000, 108500]);
  assert.deepEqual(f.searches, Array.from({ length: 8 }, (_, i) => 101500 + i * 2500));
  assert.equal((await f.feed(1, '这是一段正常的讲话')).mode, 'asr');
});

test('Discovery waits for fluent speech after a miss and still identifies singing after an intro', async t => {
  const f = rollingFixture(t, { mockLyricSearch: async raw => raw === second[0] ? { title: '简单爱' } : null });
  await f.start('');
  assert.equal((await f.feed(3, '大家好欢迎来到这里')).mode, 'listening');
  assert.equal((await f.feed(1, '今天我们来看这个视频')).mode, 'asr');
  await f.feed(12, '');
  const found = await f.feed(1, second[0]);
  assert.equal(found.mode, 'lyrics');
  assert.equal(found.track.title, '简单爱');
  assert.equal(found.anchored, true);
});

test('A delayed discovery cannot overwrite another video or reuse its audio', async t => {
  const pending = Promise.withResolvers();
  const f = rollingFixture(t, { mockLyricSearch: () => pending.promise });
  await f.start('');
  await f.feed(3, second[0]);
  await f.start('演唱会《淘汰》', 'b');
  pending.resolve({ title: '简单爱' });
  await flush();
  const s = await f.hub.getState();
  assert.equal(s.track.title, '淘汰');
  assert.equal(s.anchored, false);
  assert.equal(f.starts, 1);
});

test('Douyin feed uses source and slide ID before hydration, rejects adjacent text and sends pause once', () => {
  const events = {}, sent = [];
  let poll, clock = 10000;
  const rect = (top, bottom) => ({ top, bottom, left: 20, right: 420, width: 400, height: bottom - top });
  const text = (innerText, top, bottom) => ({ innerText, getBoundingClientRect: () => rect(top, bottom) });
  const current = text('《淘汰》', 550, 600);
  const nodes = [text('《上一条》', -100, 15), text('《下一条》', 790, 860), current];
  let id = '';
  const card = {
    matches: () => true,
    getAttribute: k => k === 'data-e2e-vid' ? id : '',
    getBoundingClientRect: () => rect(0, 800),
    querySelectorAll: s => s === '[data-e2e="video-desc"]' ? nodes : [],
  };
  const video = {
    tagName: 'VIDEO', readyState: 4, paused: false, ended: false, currentTime: 1,
    duration: 60, currentSrc: 'https://cdn.invalid/path/a?token=1', volume: 1,
    getAttribute: () => '', parentElement: card, getBoundingClientRect: () => rect(10, 790),
  };
  const previous = { ...video, getBoundingClientRect: () => rect(-250, 550), currentSrc: 'old' };
  const document = {
    title: '《旧标题》', hidden: false, body: {},
    querySelectorAll: () => [previous, video],
    addEventListener: (name, cb) => { events[name] = () => cb({ target: video }); },
    createTreeWalker: () => ({ nextNode: () => null }),
  };
  runInNewContext(readFileSync(join(root, 'integrations/browser-extension/content.js'), 'utf8'), {
    document, window: { innerHeight: 800, innerWidth: 1200 }, NodeFilter: { SHOW_ELEMENT: 1 },
    location: new URL('https://www.douyin.com/?recommend=1'), URLSearchParams,
    chrome: { runtime: { id: 'ext', sendMessage: msg => sent.push(msg.payload) } },
    Date: { now: () => clock }, setInterval: fn => (poll = fn), clearInterval: () => { poll = null; },
  });
  assert.equal(sent[0].desc, '《淘汰》');
  assert.equal(sent[0].title, '');
  video.currentSrc = 'https://cdn.invalid/path/b?token=2';
  events.loadedmetadata();
  assert.notEqual(sent[1].videoKey, sent[0].videoKey);
  assert.equal(sent[1].desc, '');
  current.innerText = '《简单爱》';
  video.currentSrc = 'https://cdn.invalid/path/b?token=3';
  clock += 300;
  poll();
  assert.equal(sent[2].videoKey, sent[1].videoKey);
  assert.equal(sent[2].desc, '《简单爱》');
  id = 'new-slide';
  events.play();
  assert.notEqual(sent[3].videoKey, sent[2].videoKey);
  video.paused = true;
  events.pause();
  events.pause();
  events.seeked();
  assert.equal(sent.length, 5);
  assert.equal(sent[4].playing, false);
  assert.equal(poll, null);
  video.paused = false;
  events.play();
  assert.equal(sent[5].playing, true);
  document.hidden = video.paused = true;
  events.pause();
  assert.equal(sent.length, 6);
  assert.equal(poll, null);
});

test('Extension relay ignores a delayed pause or background heartbeat from a previous tab', async () => {
  let relay;
  const posted = [];
  runInNewContext(readFileSync(join(root, 'integrations/browser-extension/background.js'), 'utf8'), {
    AbortController, setTimeout, clearTimeout,
    chrome: { runtime: { onMessage: { addListener: cb => { relay = cb; } } } },
    fetch: async (_, opts) => { posted.push(JSON.parse(opts.body)); return Response.json({}); },
  });
  const send = (id, active, playing) => new Promise(resolve => relay({
    type: 'VIDEO_CONTEXT', payload: { videoKey: String(id), playing },
  }, { tab: { id, active } }, resolve));
  await send(1, true, true);
  await send(2, true, true);
  await send(1, false, false);
  await send(1, false, true);
  await send(2, true, false);
  assert.deepEqual(posted.map(p => p.videoKey), ['1', '2', '2']);
});

test('A manual fingerprint already in flight cannot overwrite a new browser video', async t => {
  const pending = Promise.withResolvers();
  const hub = createVideoLyricsAdapter({
    mockAudioWorker: {
      async capture() { return { ok: true, rms: 0.2, pcmBase64: 'AAAAAA==' }; },
      close() {},
    },
    mockRecognize: () => pending.promise,
    mockFetchLyrics: async () => lyrics(verse),
  });
  t.after(() => hub.close());
  const request = hub.recognizeNow({ manual: true });
  await flush();
  await hub.ingestBrowserContext({ site: 'youtube', videoKey: 'new', captionText: '新的字幕' });
  pending.resolve({ matched: true, title: '上一条', offsetSec: 2 });
  const result = await request;
  assert.equal(result.caption, '新的字幕');
  assert.equal(result.track, null);
  assert.equal(result.mode, 'captions');
});

test('Hydrated clip preserves samples, a repeated tail does not rewind, and a closed tab expires', async t => {
  const f = rollingFixture(t);
  await f.start('');
  await f.feed(1, verse[0]);
  f.ctx.desc = '《淘汰》';
  f.ctx.duration = 85;
  await f.hub.ingestBrowserContext(f.ctx);
  const s = await f.feed(1, verse[0]);
  assert.equal(s.anchored, true);
  assert.equal(f.starts, 1);
  assert.equal(f.decodes[0].length, 16000);
  const repeated = await f.feed(2, verse[0]);
  assert.equal(repeated.currentLine, verse[1]);
  t.mock.timers.tick(10_000);
  assert.equal(f.stops, 1);
  assert.equal((await f.hub.getState()).mode, 'idle');
});

test('A completed phrase near the end of a 2.6s window advances exactly once during decode', async t => {
  // 24 matching tokens plus one trailing syllable gives an end ratio of 0.96.
  const phrase = '甲乙丙丁戊己庚辛'.repeat(3);
  const f = rollingFixture(t, {
    mockFetchLyrics: async () => lyrics([phrase, ...verse.slice(1)]),
    mockTranscribe: async () => {
      if (f.text.endsWith('你')) t.mock.timers.tick(180);
      return f.text;
    },
  });
  await f.start();
  await f.feed(4, phrase.slice(0, 8));
  const s = await f.feed(2, phrase + '你');
  assert.equal(s.positionSec, 5.13); // 2 + 0.95 * 3 + 0.04 * 2.6 + 0.18
  assert.equal(s.currentLine, verse[1]);
});

test('A full exact LRC can win while the other provider is still pending', async t => {
  const slow = Promise.withResolvers();
  const lrc = Array.from({ length: 40 }, (_, i) => `[00:${String(i).padStart(2, '0')}]测试行${i}`).join('\n');
  const hub = createVideoLyricsAdapter({
    mockAudioWorker: { close() {} },
    fetchImpl: async url => {
      if (url.includes('163.com')) return slow.promise;
      if (url.includes('musicu.fcg')) {
        const list = [{ mid: 'one', name: '简单爱', singer: [{ name: '周杰伦' }] }];
        return Response.json({ req: { data: { body: { song: { list } } } } });
      }
      return Response.json({ lyric: lrc });
    },
  });
  t.after(() => { slow.resolve(Response.json({})); hub.close(); });
  const result = await Promise.race([
    hub.ingestBrowserContext({ desc: '《简单爱》 #周杰伦', playing: false }),
    flush().then(() => null),
  ]);
  assert.equal(result?.totalLines, 40);
  assert.equal(result.track.source, 'qq');
});

test('Windows JSON fallback uses IPv4 with or without a proxy and never escapes injected fetch', async () => {
  // Isolate the Windows transport with fake OS bindings even on Linux CI.
  const source = readFileSync(join(root, 'server/adapters/video-lyrics.mjs'), 'utf8');
  const transport = source.slice(source.indexOf('async function fetchJsonWithFallback'), source.indexOf('const norm ='));
  const calls = [];
  let proxy = '';
  const request = runInNewContext(transport + '\nfetchJsonWithFallback', {
    AbortSignal, join, process: { env: {} }, windows: true,
    fetch: async () => { throw new Error('timeout'); },
    getWindowsProxy: async () => proxy,
    execFileAsync: async (file, args) => { calls.push({ file, args }); return { stdout: '{"ok":true}' }; },
  });
  const url = 'https://example.invalid/musicu.fcg';
  const options = { method: 'POST', body: '{"test":1}', headers: { Accept: 'application/json' } };
  assert.equal(await request(url, options, async () => { throw new Error('mock failure'); }), null);
  assert.equal(calls.length, 0);
  assert.equal((await request(url, options)).ok, true);
  assert.match(calls[0].file, /curl\.exe$/);
  assert.ok(calls[0].args.includes('-4'));
  assert.ok(calls[0].args.includes(options.body));
  assert.ok(!calls[0].args.includes('--proxy'));
  proxy = 'http://localhost:1234';
  await request(url, options);
  assert.equal(calls[1].args[calls[1].args.indexOf('--proxy') + 1], proxy);
});

test('Music Brain encodes valid 16kHz WAV and identifies songs via Gemini Audio, Qwen-Omni, and ACRCloud', async () => {
  const samples = new Int16Array(16000 * 3);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.round(Math.sin(i / 20) * 12000);
  const wav = encodeWav16k(samples);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.length, 44 + samples.length * 2);

  // 1. Gemini Native Audio
  let lastUrl = '';
  let lastBody = null;
  const geminiBrain = createMusicBrain({
    afpDir: join(tmpdir(), 'undef-no-afp'),
    getConfig: () => ({ musicBrain: { enabled: true, provider: 'gemini', geminiApiKey: 'test-gemini-key', geminiModel: 'gemini-2.5-flash' } }),
    fetchImpl: async (url, opts) => {
      lastUrl = url;
      lastBody = JSON.parse(opts.body);
      return Response.json({
        candidates: [{
          content: {
            parts: [{ text: '{"isMusic":true,"title":"《巴赫旧约》","artist":"汪苏泷","currentLine":"窗外摇曳着紫色的风铃","confidence":0.92}' }],
          },
        }],
      });
    },
  });
  const gHit = await geminiBrain.identifyWithAudioAi(samples, { hint: '钢琴版' });
  assert.match(lastUrl, /gemini-2\.5-flash:generateContent\?key=test-gemini-key/);
  assert.equal(lastBody.contents[0].parts[1].inlineData.mimeType, 'audio/wav');
  assert.equal(gHit.matched, true);
  assert.equal(gHit.source, 'audio-ai:gemini');
  assert.equal(gHit.title, '巴赫旧约');
  assert.equal(gHit.currentLine, '窗外摇曳着紫色的风铃');

  // 2. OpenAI / Qwen-Omni Audio
  const qwenBrain = createMusicBrain({
    afpDir: join(tmpdir(), 'undef-no-afp'),
    getConfig: () => ({ musicBrain: { enabled: true, provider: 'openai', openaiApiKey: 'sk-qwen-test', openaiModel: 'qwen-omni-turbo' } }),
    fetchImpl: async (url, opts) => {
      assert.equal(opts.headers.Authorization, 'Bearer sk-qwen-test');
      const body = JSON.parse(opts.body);
      assert.equal(body.model, 'qwen-omni-turbo');
      assert.equal(body.messages[0].content[1].type, 'input_audio');
      return Response.json({
        choices: [{ message: { content: '```json\n{"isMusic":true,"title":"发如雪","artist":"周杰伦","currentLine":"红尘醉微醺的岁月","confidence":0.88}\n```' } }],
      });
    },
  });
  const qHit = await qwenBrain.identifyWithAudioAi(samples);
  assert.equal(qHit.matched, true);
  assert.equal(qHit.source, 'audio-ai:openai');
  assert.equal(qHit.title, '发如雪');

  // 3. ACRCloud Music + Humming fallback
  let acrMode = 'music';
  const acrBrain = createMusicBrain({
    afpDir: join(tmpdir(), 'undef-no-afp'),
    getConfig: () => ({ musicBrain: { enabled: true, acrHost: 'identify-cn-north-1.acrcloud.cn', acrAccessKey: 'ak', acrAccessSecret: 'secret' } }),
    fetchImpl: async (url, opts) => {
      assert.equal(url, 'https://identify-cn-north-1.acrcloud.cn/v1/identify');
      assert.ok(opts.body instanceof FormData);
      assert.equal(opts.body.get('access_key'), 'ak');
      assert.ok(opts.body.get('signature'));
      return Response.json(acrMode === 'music'
        ? { status: { code: 0 }, metadata: { music: [{ title: '晴天', artists: [{ name: '周杰伦' }], play_offset_ms: 42500 }] } }
        : { status: { code: 0 }, metadata: { humming: [{ title: '七里香', artists: [{ name: '周杰伦' }], score: 0.72 }] } });
    },
  });
  const aMusic = await acrBrain.identifyWithAcrCloud(samples);
  assert.equal(aMusic.matched, true);
  assert.equal(aMusic.title, '晴天');
  assert.equal(aMusic.offsetSec, 42.5);
  acrMode = 'humming';
  const aHum = await acrBrain.identifyWithAcrCloud(samples);
  assert.equal(aHum.matched, true);
  assert.equal(aHum.source, 'acrcloud-humming');
  assert.equal(aHum.title, '七里香');
  assert.equal(aHum.offsetSec, null);
});

test('Real-time Streaming Zipformer path uses 250ms chunks and anchors immediately with exact token timestamps', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 200_000 });
  let streamMs = 0;
  let streamCb = null;
  let offlineCalls = 0;
  const hub = createVideoLyricsAdapter({
    mockAudioWorker: {
      async startStream(ms, cb) { streamMs = ms; streamCb = cb; },
      async stopStream() {},
      close() {},
    },
    mockTranscribe: async () => { offlineCalls++; return ''; },
    mockStreamingSession: () => {
      let text = '';
      return {
        reset() { text = ''; },
        acceptInt16(_samples, endedAt) {
          text = '我说了所有的谎';
          return {
            text,
            tokens: [...text],
            timestamps: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7],
            changed: true,
            streamStartWallMs: endedAt - 750,
            lastTokenSec: 0.7,
            lastTokenWallMs: endedAt - 50,
            fedSec: 0.75,
          };
        },
      };
    },
    mockFetchLyrics: async () => lyrics(verse),
  });
  t.after(() => hub.close());

  await hub.ingestBrowserContext({ videoKey: 'stream-1', site: 'douyin', playing: true, desc: '现场《淘汰》', currentTime: 0 });
  assert.equal(streamMs, 250);
  assert.ok(typeof streamCb === 'function');
  const pcmBase64 = Buffer.alloc(4000 * 2, 1).toString('base64');
  t.mock.timers.tick(250);
  streamCb({ ok: true, startedAt: Date.now() - 250, endedAt: Date.now(), rms: 0.15, pcmBase64 });
  const st = await hub.getState();
  assert.equal(st.anchored, true);
  assert.equal(st.currentLine, '我说了所有的谎'); // exact 4.90s right as last token finishes (50ms ago)
  assert.equal(st.positionSec, 4.9);
  assert.equal(offlineCalls, 0); // Fast path locked without blocking on SenseVoiceSmall!
  t.mock.timers.tick(150);
  assert.equal((await hub.getState()).currentLine, '你全都相信'); // transitions smoothly at 5.05s!
});

test('Hub brain & overlay routes mask secrets, preserve keys on partial update, and fall back to Audio AI', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'undef-brain-'));
  const mockWorker = {
    async capture() {
      const pcm = Buffer.alloc(16000 * 3 * 2, 1);
      return { ok: true, startedAt: Date.now() - 3000, endedAt: Date.now(), sampleRate: 16000, samples: 48000, rms: 0.2, pcmBase64: pcm.toString('base64') };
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
    mockAfp: async () => ({ matched: false }),
    mockAudioAi: async () => ({
      matched: true, source: 'audio-ai:gemini', title: '巴赫旧约', artist: '汪苏泷',
      currentLine: '窗外摇曳着紫色的风铃', confidence: 0.93,
    }),
    mockFetchLyrics: async () => ({
      source: 'netease',
      lines: [
        { time: 10, text: '窗外摇曳着紫色的风铃' },
        { time: 15, text: '像你清脆在耳边的声音' },
        { time: 20, text: '这世界太大太喧嚣' },
        { time: 25, text: '幸好有你陪着我走' },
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

  // 1. Save Gemini key via PUT /api/media/video-lyrics/brain -> masked in /api/config!
  const saved = await (await fetch(base + 'media/video-lyrics/brain', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'gemini', geminiApiKey: 'super-secret-key', geminiModel: 'gemini-2.5-flash' }),
  })).json();
  assert.equal(saved.ok, true);
  assert.equal(saved.musicBrain.hasGeminiApiKey, true);
  assert.equal(saved.musicBrain.geminiApiKey, undefined);

  const pubCfg = await (await fetch(base + 'config')).json();
  assert.equal(pubCfg.musicBrain.hasGeminiApiKey, true);
  assert.equal(pubCfg.musicBrain.geminiApiKey, undefined);

  // 2. Partial update without geminiApiKey preserves the saved secret
  await fetch(base + 'media/video-lyrics/brain', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ geminiModel: 'gemini-2.5-pro' }),
  });
  assert.equal(server.hub.config.musicBrain.geminiApiKey, 'super-secret-key');
  assert.equal(server.hub.config.musicBrain.geminiModel, 'gemini-2.5-pro');

  // 3. Overlay route toggles desktopOverlay cleanly
  const ov = await (await fetch(base + 'media/video-lyrics/overlay', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'show' }),
  })).json();
  assert.equal(ov.ok, true);
  assert.equal(ov.desktopOverlay, true);

  // 4. Manual recognize falls back to Audio AI when Shazam + NetEase AFP miss, and locks immediately via currentLine!
  const rec = await (await fetch(base + 'media/video-lyrics/recognize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })).json();
  assert.equal(rec.mode, 'lyrics');
  assert.equal(rec.track.title, '巴赫旧约');
  assert.equal(rec.anchored, true);
  assert.ok(['窗外摇曳着紫色的风铃', '像你清脆在耳边的声音'].includes(rec.currentLine));
});

test('Zero-key Antigravity CLI Helium stream-json worker pre-warms, reads temp WAV, parses JSON, and cleans up', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'undef-agy-ear-'));
  const fakeAgy = join(dir, 'fake-agy.mjs');
  const brainDir = join(dir, 'brain');
  await writeFile(fakeAgy, `
    import { createInterface } from 'node:readline';
    import { existsSync } from 'node:fs';
    const args = process.argv.slice(2);
    if (!args.includes('--input-format') || !args.includes('stream-json')) process.exit(2);
    if (!args.includes('gemini-helium-low')) process.exit(3);
    process.stdout.write(JSON.stringify({ event: 'init', conversation_id: 'cid-1' }) + '\\n');
    const rl = createInterface({ input: process.stdin });
    rl.on('line', line => {
      const msg = JSON.parse(line);
      const content = msg?.message?.content || '';
      const m = /Call read_file on (\\S+\\.wav)/.exec(content);
      const hasWav = Boolean(m && existsSync(m[1]));
      process.stdout.write(JSON.stringify({
        event: 'result',
        result: {
          status: 'SUCCESS',
          response: hasWav
            ? JSON.stringify({ isMusic: true, title: '发如雪', artist: '周杰伦', currentLine: '红尘醉微醺的岁月', confidence: 0.96 })
            : JSON.stringify({ isMusic: false, title: '', artist: '', currentLine: '', confidence: 0 }),
        },
      }) + '\\n');
    });
  `, 'utf8');

  const brain = createMusicBrain({
    afpDir: join(dir, 'no-afp'),
    agyBrainDir: brainDir,
    agyExecutable: fakeAgy,
    getConfig: () => ({ musicBrain: { enabled: true, provider: 'auto', agyModel: 'gemini-helium-low' } }),
  });
  t.after(async () => {
    brain.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  assert.equal(brain.status().agyCliAvailable, true);
  assert.equal(brain.status().audioAiConfigured, true);
  assert.equal(brain.status().audioAiProvider, 'agy');
  assert.equal(brain.warmup(), true);

  const samples = new Int16Array(16000 * 3);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.round(Math.sin(i / 18) * 10000);
  const hit = await brain.identifyWithAudioAi(samples, { hint: '周杰伦现场' });
  assert.equal(hit.matched, true);
  assert.equal(hit.source, 'agy:gemini-helium-low');
  assert.equal(hit.title, '发如雪');
  assert.equal(hit.artist, '周杰伦');
  assert.equal(hit.currentLine, '红尘醉微醺的岁月');
});

test('Fandom hashtags (#谦友 / #苏璞) never hijack overlay and low-confidence tags wait for audio confirmation', async t => {
  const xue = extractSongFromBrowserContext({ site: 'douyin', desc: '太好听了 #薛之谦 #谦友 #天外来物' });
  assert.equal(xue?.title || '', '');
  assert.equal(xue?.artist, '薛之谦');

  const wang = extractSongFromBrowserContext({ site: 'douyin', desc: '现场封神 #汪苏泷 #苏璞 #十万伏特' });
  assert.equal(wang?.title || '', '');
  assert.equal(wang?.artist, '汪苏泷');

  // Even a plausible #周杰伦 #简单爱 hashtag stays in silent rolling-discover until audio confirms it
  const f = rollingFixture(t, {
    mockFetchLyrics: async (title) => ({ source: 'qq', artist: '周杰伦', lines: timed(title === '简单爱' ? second : verse) }),
  });
  const init = await f.start('#周杰伦 #简单爱');
  assert.equal(init.mode, 'listening');
  assert.equal(init.track, null); // Never shows unconfirmed hashtag song before audio matches!
  const confirmed = await f.feed(3, second[0]);
  assert.equal(confirmed.mode, 'lyrics');
  assert.equal(confirmed.track.title, '简单爱');
  assert.equal(confirmed.anchored, true);
});
