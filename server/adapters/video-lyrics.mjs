// Video Lyrics & Live Captions Adapter — GPL-3.0-only
// Dual-engine:
//  1) Windows WASAPI Loopback audio capture -> Shazam acoustic fingerprint (SongRec GPL-3.0)
//     -> Multi-source synced LRC lookup (NetEase Cloud Music / QQ Music / LRCLIB)
//  2) Windows 11 Live Captions UIA fallback (inspired by LiveCaptions-Translator)
//     for spoken videos, podcasts, covers, or unmatched clips.

import { execFile, spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { recognizeSamples } from './shazam-fp.mjs';
import { createAsrEngine, fuzzySnapToLrc, searchSongByLyric } from './asr-engine.mjs';

const windows = process.platform === 'win32';
const execFileAsync = promisify(execFile);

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

export function parseLrc(lrcText, transText = '') {
  if (typeof lrcText !== 'string' || !lrcText.trim()) return [];
  const raw = lrcText.replace(/^\uFEFF/, '');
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
      if (!text) continue;
      for (const time of times) out.push({ time: Number(time.toFixed(3)), text });
    }
    return out.sort((a, b) => a.time - b.time);
  };

  const lines = parseOne(raw);
  if (!lines.length) return [];
  const trans = parseOne(transText);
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

// Persistent Windows PowerShell worker for WASAPI Loopback capture + LiveCaptions UIA
const WORKER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;

public static class VideoAudioWorker {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class EnumCom {}
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IEnum { int E(int f, int m, out IntPtr d); int GetDefaultAudioEndpoint(int f, int r, out IDev e); }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDev { int Activate(ref Guid i, int c, IntPtr a, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
  [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IClient {
    int Initialize(int sm, int fl, long dur, long per, IntPtr fmt, IntPtr guid);
    int GetBufferSize(out uint n); int GetStreamLatency(out long l); int GetCurrentPadding(out uint n);
    int IsFormatSupported(int sm, IntPtr f, out IntPtr c); int GetMixFormat(out IntPtr f);
    int GetDevicePeriod(out long d, out long m); int Start(); int Stop(); int Reset();
    int SetEventHandle(IntPtr e); int GetService(ref Guid r, [MarshalAs(UnmanagedType.IUnknown)] out object p);
  }
  [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ICap {
    int GetBuffer(out IntPtr d, out uint n, out uint fl, out ulong dp, out ulong qp);
    int ReleaseBuffer(uint n); int GetNextPacketSize(out uint n);
  }
  [StructLayout(LayoutKind.Sequential)] struct WFX {
    public ushort tag, ch; public uint rate, avg; public ushort align, bits, cb;
  }

  public static object Capture(int ms) {
    if (ms < 1500) ms = 1500;
    if (ms > 10000) ms = 10000;
    var en = (IEnum)new EnumCom();
    IDev dev; Marshal.ThrowExceptionForHR(en.GetDefaultAudioEndpoint(0, 1, out dev));
    Guid gc = typeof(IClient).GUID; object oc; Marshal.ThrowExceptionForHR(dev.Activate(ref gc, 23, IntPtr.Zero, out oc));
    var cl = (IClient)oc;
    IntPtr pf; Marshal.ThrowExceptionForHR(cl.GetMixFormat(out pf));
    var wf = (WFX)Marshal.PtrToStructure(pf, typeof(WFX));
    int sr = (int)wf.rate, ch = wf.ch, bits = wf.bits;
    bool flt = wf.tag == 3 || (wf.tag == 0xFFFE && bits == 32);
    Marshal.ThrowExceptionForHR(cl.Initialize(0, 0x00020000, 10000000, 0, pf, IntPtr.Zero));
    Marshal.FreeCoTaskMem(pf);
    Guid gp = typeof(ICap).GUID; object op; Marshal.ThrowExceptionForHR(cl.GetService(ref gp, out op));
    var cap = (ICap)op;
    var mono = new List<float>(sr * (ms / 1000 + 1));
    long startedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    Marshal.ThrowExceptionForHR(cl.Start());
    var sw = Stopwatch.StartNew();
    try {
      while (sw.ElapsedMilliseconds < ms) {
        Thread.Sleep(15);
        uint pkt = 0; Marshal.ThrowExceptionForHR(cap.GetNextPacketSize(out pkt));
        while (pkt > 0) {
          IntPtr ptr; uint fr, fl; ulong dp, qp;
          Marshal.ThrowExceptionForHR(cap.GetBuffer(out ptr, out fr, out fl, out dp, out qp));
          try {
            if ((fl & 2) != 0) { for (int f = 0; f < fr; f++) mono.Add(0f); }
            else if (flt && bits == 32) {
              var b = new float[fr * ch]; Marshal.Copy(ptr, b, 0, b.Length);
              for (int f = 0; f < fr; f++) { float s = 0; int k = f * ch; for (int c = 0; c < ch; c++) s += b[k + c]; mono.Add(s / ch); }
            } else if (bits == 16) {
              var b = new short[fr * ch]; Marshal.Copy(ptr, b, 0, b.Length);
              for (int f = 0; f < fr; f++) { float s = 0; int k = f * ch; for (int c = 0; c < ch; c++) s += b[k + c] / 32768f; mono.Add(s / ch); }
            }
          } finally { Marshal.ThrowExceptionForHR(cap.ReleaseBuffer(fr)); }
          Marshal.ThrowExceptionForHR(cap.GetNextPacketSize(out pkt));
        }
      }
    } finally { cl.Stop(); }
    long endedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    // Anti-aliased box-averaging downsample from sr -> 16000 Hz mono Int16
    double ratio = (double)sr / 16000.0;
    int outLen = (int)(mono.Count / ratio);
    var bytes = new byte[outLen * 2];
    double sumSq = 0;
    for (int i = 0; i < outLen; i++) {
      int start = (int)Math.Floor(i * ratio);
      int end = (int)Math.Floor((i + 1) * ratio);
      if (end <= start) end = start + 1;
      if (end > mono.Count) end = mono.Count;
      double acc = 0;
      for (int j = start; j < end; j++) acc += mono[j];
      double v = acc / (end - start);
      if (v > 1.0) v = 1.0; else if (v < -1.0) v = -1.0;
      sumSq += v * v;
      short s16 = (short)Math.Round(v * 32767.0);
      bytes[i * 2] = (byte)(s16 & 0xFF);
      bytes[i * 2 + 1] = (byte)((s16 >> 8) & 0xFF);
    }
    double rms = outLen > 0 ? Math.Sqrt(sumSq / outLen) : 0;
    return new { ok = true, startedAt, endedAt, sampleRate = 16000, samples = outLen, rms = Math.Round(rms, 5), pcmBase64 = Convert.ToBase64String(bytes) };
  }

  public static object ReadLiveCaptions() {
    var procs = Process.GetProcessesByName("LiveCaptions");
    if (procs.Length == 0) return new { ok = true, running = false, text = "" };
    int pid = procs[0].Id;
    try {
      var cond = new PropertyCondition(AutomationElement.ProcessIdProperty, pid);
      var win = AutomationElement.RootElement.FindFirst(TreeScope.Children, cond);
      if (win == null) return new { ok = true, running = true, text = "" };
      var tbCond = new PropertyCondition(AutomationElement.AutomationIdProperty, "CaptionsTextBlock");
      var el = win.FindFirst(TreeScope.Descendants, tbCond);
      if (el == null) {
        var textCond = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text);
        var all = win.FindAll(TreeScope.Descendants, textCond);
        string best = "";
        for (int i = 0; i < all.Count; i++) {
          var name = all[i].Current.Name ?? "";
          if (name.Length > best.Length) best = name;
        }
        return new { ok = true, running = true, text = best.Trim() };
      }
      return new { ok = true, running = true, text = (el.Current.Name ?? "").Trim() };
    } catch (Exception ex) {
      return new { ok = false, running = true, text = "", error = ex.Message };
    }
  }
}
"@ -ReferencedAssemblies UIAutomationClient, UIAutomationTypes

[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $line = $line.Trim()
  if (-not $line) { continue }
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    if ($req.cmd -eq 'capture') {
      $dur = if ($req.durationMs) { [int]$req.durationMs } else { 4500 }
      $res = [VideoAudioWorker]::Capture($dur)
      [Console]::Out.WriteLine((@{ id = $id; result = $res } | ConvertTo-Json -Compress -Depth 4))
    } elseif ($req.cmd -eq 'livecaptions') {
      $res = [VideoAudioWorker]::ReadLiveCaptions()
      [Console]::Out.WriteLine((@{ id = $id; result = $res } | ConvertTo-Json -Compress -Depth 4))
    } elseif ($req.cmd -eq 'captions_ctrl') {
      if ($req.action -eq 'stop') {
        Get-Process -Name LiveCaptions -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
        [Console]::Out.WriteLine((@{ id = $id; result = @{ ok = $true; running = $false } } | ConvertTo-Json -Compress))
      } else {
        $existing = Get-Process -Name LiveCaptions -ErrorAction SilentlyContinue
        if (-not $existing) { Start-Process -FilePath "$env:SystemRoot\System32\LiveCaptions.exe" }
        [Console]::Out.WriteLine((@{ id = $id; result = @{ ok = $true; running = $true } } | ConvertTo-Json -Compress))
      }
    } else {
      [Console]::Out.WriteLine((@{ id = $id; error = 'unknown cmd' } | ConvertTo-Json -Compress))
    }
  } catch {
    [Console]::Out.WriteLine((@{ id = $req.id; error = $_.Exception.Message } | ConvertTo-Json -Compress))
  }
  [Console]::Out.Flush()
}
`;

function createAudioWorker() {
  let proc = null, readyPromise = null, nextId = 1, idleTimer = null, closed = false;
  const inflight = new Map();

  function shutdown() {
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
    idleTimer = setTimeout(shutdown, 120_000);
    idleTimer.unref?.();
  }

  async function ensure() {
    if (closed || !windows) throw Object.assign(new Error('仅支持 Windows 系统音频内录'), { statusCode: 501 });
    if (readyPromise) return readyPromise;
    readyPromise = new Promise((resolve, reject) => {
      const child = spawn('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand',
        Buffer.from(WORKER_SCRIPT, 'utf16le').toString('base64'),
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
    const res = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(options.timeoutMs || 6500) });
    if (res.ok) return await res.json();
  } catch {}
  if (fetchImpl !== globalThis.fetch || !windows) return null;
  const proxy = await getWindowsProxy();
  if (!proxy) return null;
  const args = ['-fsSL', '--max-time', '8', '--proxy', proxy];
  if (options.method === 'POST') args.push('-X', 'POST');
  for (const [k, v] of Object.entries(options.headers || {})) args.push('-H', `${k}: ${v}`);
  if (options.body) args.push('--data-raw', String(options.body));
  args.push(url);
  try {
    const { stdout } = await execFileAsync(
      join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'curl.exe'),
      args, { windowsHide: true, timeout: 10_000, maxBuffer: 2 * 1024 * 1024 },
    );
    return JSON.parse(stdout);
  } catch { return null; }
}

const norm = s => String(s || '').toLowerCase().replace(/[\s()[\]【】《》'"·\-_/]+/g, '');

async function fetchSyncedLyrics(title, artist, { fetchImpl = globalThis.fetch } = {}) {
  const cleanTitle = String(title || '').trim();
  const cleanArtist = String(artist || '').trim();
  if (!cleanTitle) return { source: '', lines: [] };
  const query = [cleanTitle, cleanArtist].filter(Boolean).join(' ');

  // 1. NetEase Cloud Music (best for Mandopop / Douyin / ACG / bilingual translation)
  try {
    const search = await fetchJsonWithFallback('https://music.163.com/api/search/get', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Referer: 'https://music.163.com/',
        'User-Agent': 'Mozilla/5.0',
        Cookie: 'appver=1.5.0.75771',
      },
      body: new URLSearchParams({ s: query, type: '1', limit: '6', offset: '0' }).toString(),
    }, fetchImpl);
    const songs = Array.isArray(search?.result?.songs) ? search.result.songs : [];
    const targetT = norm(cleanTitle), targetA = norm(cleanArtist);
    const ranked = songs
      .map(song => {
        const sT = norm(song.name);
        const sA = norm((song.artists || []).map(a => a.name).join(''));
        let score = 0;
        if (sT === targetT) score += 6;
        else if (sT.includes(targetT) || targetT.includes(sT)) score += 3;
        if (targetA && (sA.includes(targetA) || targetA.includes(sA))) score += 4;
        return { song, score };
      })
      .sort((a, b) => b.score - a.score);
    for (const { song } of ranked.slice(0, 3)) {
      const lr = await fetchJsonWithFallback(
        `https://music.163.com/api/song/lyric?id=${song.id}&lv=-1&kv=-1&tv=-1`,
        { headers: { Referer: 'https://music.163.com/', 'User-Agent': 'Mozilla/5.0' } },
        fetchImpl,
      );
      const lines = parseLrc(lr?.lrc?.lyric || '', lr?.tlyric?.lyric || '');
      if (lines.length >= 2) return { source: 'netease', lines };
    }
  } catch {}

  // 2. LRCLIB (clean global synced lyrics, excellent English / Japanese / Mandarin coverage)
  try {
    const params = new URLSearchParams({ track_name: cleanTitle });
    if (cleanArtist) params.set('artist_name', cleanArtist);
    const list = await fetchJsonWithFallback(`https://lrclib.net/api/search?${params}`, {
      headers: { 'User-Agent': 'Undef/0.5.5' },
    }, fetchImpl);
    if (Array.isArray(list)) {
      const hit = list.find(item => typeof item?.syncedLyrics === 'string' && item.syncedLyrics.includes('['));
      if (hit) {
        const lines = parseLrc(hit.syncedLyrics);
        if (lines.length >= 2) return { source: 'lrclib', lines };
      }
    }
  } catch {}

  // 3. QQ Music fallback (great for Tencent exclusives)
  try {
    const qqSearch = await fetchJsonWithFallback(
      `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=${encodeURIComponent(query)}&p=1&n=4&format=json`,
      { headers: { Referer: 'https://y.qq.com/', 'User-Agent': 'Mozilla/5.0' } },
      fetchImpl,
    );
    const list = qqSearch?.data?.song?.list || [];
    for (const item of list.slice(0, 2)) {
      if (!item?.songmid) continue;
      const lr = await fetchJsonWithFallback(
        `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${encodeURIComponent(item.songmid)}&format=json&nobase64=1`,
        { headers: { Referer: 'https://y.qq.com/', 'User-Agent': 'Mozilla/5.0' } },
        fetchImpl,
      );
      const lines = parseLrc(lr?.lyric || '', lr?.trans || '');
      if (lines.length >= 2) return { source: 'qq', lines };
    }
  } catch {}

  return { source: '', lines: [] };
}

export function createVideoLyricsAdapter({
  media,
  fetchImpl = globalThis.fetch,
  mockAudioWorker,
  mockRecognize,
  mockFetchLyrics,
  mockTranscribe,
  mockLyricSearch,
  asrDir,
} = {}) {
  const worker = mockAudioWorker || createAudioWorker();
  const recognizeFn = mockRecognize || ((samples, opts) => recognizeSamples(samples, { fetchImpl, ...opts }));
  const lyricsFn = mockFetchLyrics || ((t, a) => fetchSyncedLyrics(t, a, { fetchImpl }));
  const asr = createAsrEngine({ asrDir, mockTranscribe });
  const lyricSearchFn = mockLyricSearch || (text => searchSongByLyric(text, { fetchImpl }));
  const lyricsCache = new Map();

  let autoRecognize = true;
  let liveAsrEnabled = true;
  let offsetDeltaSec = 0;
  let mode = 'idle'; // idle | listening | lyrics | asr | captions | unmatched
  let track = null; // { title, artist, album, coverUrl, source, shazamId }
  let lines = [];
  let asrHistory = []; // rolling [{ index, text, translation, active }]
  let asrCurrentLine = '';
  let asrCurrentTrans = '';
  let asrSnapLines = [];
  let asrSnapIndex = -1;
  let asrLyricSearched = false;
  let asrLoopRunning = false;
  let asrLoopToken = 0;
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
  let liveCaptionsRunning = false;
  let lastCaptionCheckAt = 0;
  let lastError = '';
  let closed = false;

  function stopAsrLoop() {
    asrLoopToken++;
    asrLoopRunning = false;
  }

  function clearMatch() {
    stopAsrLoop();
    track = null;
    lines = [];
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

  async function processAsrChunk(int16Samples) {
    const raw = await asr.transcribeInt16(int16Samples);
    if (!raw) return '';
    // Stage 3: Snap noisy live-concert singing onto official LRC if already matched
    if (asrSnapLines.length) {
      const snapped = fuzzySnapToLrc(raw, asrSnapLines, asrSnapIndex);
      if (snapped) {
        asrSnapIndex = snapped.index;
        pushAsrLine(snapped.line.text, snapped.line.translation || '');
        return snapped.line.text;
      }
    }
    pushAsrLine(raw, '');
    // Background one-shot NetEase lyric-to-song lookup (type=1006) to identify live concerts / covers
    if (!asrLyricSearched && !asrSnapLines.length && raw.length >= 6) {
      asrLyricSearched = true;
      lyricSearchFn(raw).then(async hit => {
        if (!hit?.title || closed || mode !== 'asr') return;
        const lr = await lookupLyrics(hit.title, hit.artist);
        if (!lr?.lines?.length) return;
        const verify = fuzzySnapToLrc(raw, lr.lines, -1);
        if (verify && verify.score >= 0.52) {
          asrSnapLines = lr.lines;
          asrSnapIndex = verify.index;
          track = { title: hit.title, artist: hit.artist || '', album: '', coverUrl: '', source: 'asr+lrc' };
          // Upgrade displayed line to spotless official lyric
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
    (async () => {
      let silentStreak = 0;
      while (!closed && token === asrLoopToken && liveAsrEnabled) {
        // Stop automatically if no client polled for >12s or native music took over
        if (Date.now() - lastPollAtMs > 12_000) break;
        const np = await media?.nowPlaying?.().catch(() => null);
        if (np?.available && !isVideoMedia(np)) break;
        if (np?.available && !np.playing) {
          await new Promise(r => setTimeout(r, 800));
          continue;
        }
        try {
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
        } catch {
          await new Promise(r => setTimeout(r, 1200));
        }
      }
      if (token === asrLoopToken) asrLoopRunning = false;
    })();
  }

  function currentSongPos(playing) {
    if (!track || !lines.length) return 0;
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
    return Math.max(0, baseSongPosSec + (Date.now() - baseWallMs) / 1000 + offsetDeltaSec);
  }

  async function lookupLyrics(title, artist) {
    const key = norm(title) + '|' + norm(artist);
    const cached = lyricsCache.get(key);
    if (cached && Date.now() - cached.at < 30 * 60_000) return cached.value;
    const value = await lyricsFn(title, artist);
    if (lyricsCache.size > 64) lyricsCache.delete(lyricsCache.keys().next().value);
    lyricsCache.set(key, { value, at: Date.now() });
    return value;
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
      } else if (!liveCaptionsRunning) {
        captionText = '';
      }
    } catch {
      liveCaptionsRunning = false;
    }
  }

  async function recognizeNow({ manual = false, durationMs = 4500 } = {}) {
    if (closed) return buildState(null);
    if (recognizing) return recognizing;
    recognizing = (async () => {
      lastRecognizeAt = Date.now();
      lastError = '';
      if (!track || manual) mode = 'listening';
      try {
        const cap = await worker.capture(durationMs);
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
        const samples = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength >> 1);
        const match = await recognizeFn(samples, { timestampMs: cap.startedAt || Date.now() });
        if (match?.matched && match.title) {
          const lr = await lookupLyrics(match.title, match.artist);
          const synced = lr?.lines?.length ? lr.lines : (match.plainLyrics || []).map((t, i) => ({ time: i * 4, text: t }));
          track = {
            title: match.title,
            artist: match.artist || '',
            album: match.album || '',
            coverUrl: match.coverUrl || '',
            shazamId: match.shazamId || '',
            source: lr?.source || (match.plainLyrics?.length ? 'shazam' : ''),
          };
          lines = synced;
          // Exact song position at capture start = match.offsetSec; elapsed since capture start aligns clock.
          baseSongPosSec = Math.max(0, Number(match.offsetSec) || 0);
          baseWallMs = Number(cap.startedAt) || (Date.now() - durationMs);
          pausedAtPosSec = null;
          lastPlaying = true;
          mode = lines.length ? 'lyrics' : 'unmatched';
          if (!lines.length) lastError = `已识别《${match.title}》，暂未找到同步歌词`;
          return;
        }
        // Fallback: try parsing song title from SMTC if video title explicitly names a song
        const np = await media?.nowPlaying?.().catch(() => null);
        const parsed = extractSongFromTitle(np?.title);
        if (parsed?.title) {
          const lr = await lookupLyrics(parsed.title, parsed.artist);
          if (lr?.lines?.length) {
            track = { title: parsed.title, artist: parsed.artist || '', album: '', coverUrl: '', source: lr.source };
            lines = lr.lines;
            baseSongPosSec = Math.max(0, Number(np?.positionSec) || 0);
            baseWallMs = Date.now();
            pausedAtPosSec = null;
            mode = 'lyrics';
            return;
          }
        }
        // Fallback 2: Local Offline SenseVoiceSmall Streaming ASR (handles live concerts, covers, remixes, speech!)
        if (liveAsrEnabled && asr.isInstalled()) {
          clearMatch();
          mode = 'asr';
          lastPollAtMs = Date.now();
          await processAsrChunk(samples);
          startAsrLoop();
          return;
        }
        // Fallback 3: Windows 11 Live Captions if running
        await pollLiveCaptions(true);
        clearMatch();
        mode = liveCaptionsRunning && captionText ? 'captions' : 'unmatched';
      } catch (err) {
        lastError = err?.message || '识曲失败';
        if (!track) mode = liveCaptionsRunning && captionText ? 'captions' : 'unmatched';
      } finally {
        recognizing = null;
      }
    })();
    await recognizing;
    return buildState(await media?.nowPlaying?.().catch(() => null));
  }

  function buildState(np) {
    const isVideo = isVideoMedia(np);
    const playing = np?.available ? Boolean(np.playing) : (mode === 'lyrics' && lastPlaying);
    const pos = mode === 'lyrics' ? currentSongPos(playing) : 0;
    const idx = mode === 'lyrics' ? findLyricIndex(lines, pos) : -1;
    const cur = idx >= 0 ? lines[idx] : null;
    const next = idx >= 0 && idx + 1 < lines.length ? lines[idx + 1] : (idx === -1 && lines[0] ? lines[0] : null);
    const prev = idx > 0 ? lines[idx - 1] : null;

    // Build a compact 5-line window around current line so Lua plugin stays lightweight
    let windowLines = [];
    let currentLine = '';
    let currentTranslation = '';
    if (mode === 'lyrics') {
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
    } else if (mode === 'asr') {
      windowLines = asrHistory.map(r => ({ ...r }));
      currentLine = asrCurrentLine;
      currentTranslation = asrCurrentTrans;
    }

    const active = Boolean(
      (mode === 'listening') ||
      (mode === 'lyrics' && track && (isVideo || !np?.available || playing)) ||
      (mode === 'asr' && (asrLoopRunning || Boolean(asrCurrentLine)) && (isVideo || !np?.available || playing)) ||
      (mode === 'captions' && liveCaptionsRunning && Boolean(captionText)) ||
      (mode === 'unmatched' && isVideo && playing && Date.now() - lastRecognizeAt < 25_000),
    );

    return {
      active,
      mode,
      isVideo,
      playing,
      mediaTitle: np?.title || '',
      mediaApp: np?.appId || '',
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
      offsetDeltaSec: Number(offsetDeltaSec.toFixed(2)),
      error: lastError,
      updatedAt: new Date().toISOString(),
    };
  }

  async function getState() {
    lastPollAtMs = Date.now();
    const np = await media?.nowPlaying?.().catch(() => null);
    const now = Date.now();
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
      } else if (mode === 'lyrics' && lines.length && currentSongPos(Boolean(np.playing)) > lines.at(-1).time + 12) {
        // Song ended while video continues (e.g., medley or next clip in feed) -> re-recognize
        if (autoRecognize && np.playing && !recognizing && now - lastRecognizeAt > 12_000) {
          recognizeNow({ manual: false }).catch(() => {});
        }
      }
    } else if (!np?.available) {
      // No SMTC video reported; still poll LiveCaptions if running
      if (mode === 'unmatched' || mode === 'captions') await pollLiveCaptions(false);
    }

    if (mode === 'unmatched' || mode === 'captions' || liveCaptionsRunning) {
      await pollLiveCaptions(false);
      if (mode !== 'lyrics' && mode !== 'listening' && mode !== 'asr') {
        if (liveCaptionsRunning && captionText) mode = 'captions';
        else if (mode === 'captions' && !liveCaptionsRunning) mode = 'idle';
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
    if (typeof patch.offsetDeltaSec === 'number' && Number.isFinite(patch.offsetDeltaSec)) {
      offsetDeltaSec = Math.max(-15, Math.min(15, patch.offsetDeltaSec));
    }
    if (typeof patch.nudgeSec === 'number' && Number.isFinite(patch.nudgeSec)) {
      offsetDeltaSec = Math.max(-15, Math.min(15, offsetDeltaSec + patch.nudgeSec));
    }
    return { autoRecognize, liveAsrEnabled, offsetDeltaSec: Number(offsetDeltaSec.toFixed(2)), asr: asr.status() };
  }

  async function installAsr() {
    const proxy = await getWindowsProxy();
    return asr.install({ proxy });
  }

  async function controlCaptions(action = 'start') {
    if (!['start', 'stop'].includes(action)) {
      throw Object.assign(new Error('action 必须为 start 或 stop'), { statusCode: 400 });
    }
    const res = await worker.controlLiveCaptions(action);
    liveCaptionsRunning = Boolean(res?.running);
    if (!liveCaptionsRunning) {
      captionText = '';
      if (mode === 'captions') mode = 'idle';
    }
    return { ok: true, running: liveCaptionsRunning };
  }

  function close() {
    closed = true;
    stopAsrLoop();
    asr.close();
    worker.close();
  }

  return { getState, recognizeNow, updateConfig, controlCaptions, installAsr, asrStatus: () => asr.status(), close };
}
