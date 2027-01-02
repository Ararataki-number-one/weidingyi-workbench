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
  assert.match(plugin, /^@version\s+0\.5\.5\r?$/m);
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
