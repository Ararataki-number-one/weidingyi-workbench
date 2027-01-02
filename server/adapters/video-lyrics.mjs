// Video Lyrics & Live Captions Adapter — GPL-3.0-only
// Triple-engine v0.5.6:
//  1) Browser Companion Extension context (Douyin / Bilibili / YouTube / Web):
//     - Native CC / <track> captions (< 0.15s)
//     - Instant official LRC lookup from page title/desc/music metadata (< 0.3s)
//       * Studio MV / full song -> exact video.currentTime clock sync (50ms precision)
//       * Live concerts / piano covers / short clips -> 0.8s-stepped 4.0s continuous WASAPI rolling buffer
//         + offline SenseVoiceSmall + zero-dep Chinese Pinyin phonetic alignment -> ONLY spotless official LRC lines!
//  2) Windows WASAPI Loopback -> Shazam acoustic fingerprint (SongRec GPL-3.0) -> Multi-source LRC
//  3) Local SenseVoiceSmall speech ASR + Windows 11 Live Captions UIA fallback

import { execFile, spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { recognizeSamples } from './shazam-fp.mjs';
import { createAsrEngine, fuzzySnapToLrc, searchSongByLyric } from './asr-engine.mjs';
import { alignRollingTextToLrc, extractSongFromBrowserContext } from './pinyin-align.mjs';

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

// Persistent Windows PowerShell worker for continuous WASAPI Loopback streaming + one-shot capture + LiveCaptions UIA
const WORKER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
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

  private static readonly object OutLock = new object();
  private static volatile bool StreamRunning = false;
  private static Thread StreamThread = null;

  public static void WriteLineSafe(string jsonLine) {
    lock (OutLock) {
      Console.Out.WriteLine(jsonLine);
      Console.Out.Flush();
    }
  }

  private static void Downsample16k(List<float> mono, int sr, out byte[] bytes, out int outLen, out double rms) {
    double ratio = (double)sr / 16000.0;
    outLen = (int)(mono.Count / ratio);
    bytes = new byte[outLen * 2];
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
    rms = outLen > 0 ? Math.Sqrt(sumSq / outLen) : 0;
  }

  public static object StartStream(int chunkMs) {
    if (chunkMs < 400) chunkMs = 400;
    if (chunkMs > 2500) chunkMs = 2500;
    StopStream();
    StreamRunning = true;
    StreamThread = new Thread(() => {
      IClient cl = null;
      try {
        var en = (IEnum)new EnumCom();
        IDev dev; Marshal.ThrowExceptionForHR(en.GetDefaultAudioEndpoint(0, 1, out dev));
        Guid gc = typeof(IClient).GUID; object oc; Marshal.ThrowExceptionForHR(dev.Activate(ref gc, 23, IntPtr.Zero, out oc));
        cl = (IClient)oc;
        IntPtr pf; Marshal.ThrowExceptionForHR(cl.GetMixFormat(out pf));
        var wf = (WFX)Marshal.PtrToStructure(pf, typeof(WFX));
        int sr = (int)wf.rate, ch = wf.ch, bits = wf.bits;
        bool flt = wf.tag == 3 || (wf.tag == 0xFFFE && bits == 32);
        Marshal.ThrowExceptionForHR(cl.Initialize(0, 0x00020000, 10000000, 0, pf, IntPtr.Zero));
        Marshal.FreeCoTaskMem(pf);
        Guid gp = typeof(ICap).GUID; object op; Marshal.ThrowExceptionForHR(cl.GetService(ref gp, out op));
        var cap = (ICap)op;
        int targetSamples = Math.Max(1600, (int)((long)sr * chunkMs / 1000L));
        var mono = new List<float>(targetSamples + 4096);
        long chunkStart = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var sw = Stopwatch.StartNew();
        Marshal.ThrowExceptionForHR(cl.Start());
        try {
          while (StreamRunning) {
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
            if (mono.Count >= targetSamples || (sw.ElapsedMilliseconds >= chunkMs + 120 && mono.Count > 0)) {
              long chunkEnd = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
              byte[] bytes; int outLen; double rms;
              Downsample16k(mono, sr, out bytes, out outLen, out rms);
              mono.Clear();
              string b64 = Convert.ToBase64String(bytes);
              string line = "{\"stream\":true,\"chunk\":{\"ok\":true,\"startedAt\":" + chunkStart +
                ",\"endedAt\":" + chunkEnd + ",\"sampleRate\":16000,\"samples\":" + outLen +
                ",\"rms\":" + Math.Round(rms, 5).ToString(CultureInfo.InvariantCulture) +
                ",\"pcmBase64\":\"" + b64 + "\"}}";
              WriteLineSafe(line);
              chunkStart = chunkEnd;
              sw.Restart();
            }
          }
        } finally { cl.Stop(); }
      } catch (Exception ex) {
        string msg = (ex.Message ?? "stream error").Replace("\\", "\\\\").Replace("\"", "\\\"");
        WriteLineSafe("{\"stream\":true,\"error\":\"" + msg + "\"}");
      } finally {
        StreamRunning = false;
      }
    });
    StreamThread.IsBackground = true;
    StreamThread.Start();
    return new { ok = true, streaming = true, chunkMs };
  }

  public static object StopStream() {
    StreamRunning = false;
    var t = StreamThread;
    StreamThread = null;
    if (t != null && t.IsAlive) {
      try { t.Join(1200); } catch {}
    }
    return new { ok = true, streaming = false };
  }

  public static object Capture(int ms) {
    if (ms < 1200) ms = 1200;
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
    byte[] bytes; int outLen; double rms;
    Downsample16k(mono, sr, out bytes, out outLen, out rms);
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

[VideoAudioWorker]::WriteLineSafe('{"ready":true}')
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $line = $line.Trim()
  if (-not $line) { continue }
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    if ($req.cmd -eq 'capture') {
      $dur = if ($req.durationMs) { [int]$req.durationMs } else { 4500 }
      $res = [VideoAudioWorker]::Capture($dur)
      [VideoAudioWorker]::WriteLineSafe((@{ id = $id; result = $res } | ConvertTo-Json -Compress -Depth 4))
    } elseif ($req.cmd -eq 'stream_start') {
      $chunk = if ($req.chunkMs) { [int]$req.chunkMs } else { 800 }
      $res = [VideoAudioWorker]::StartStream($chunk)
      [VideoAudioWorker]::WriteLineSafe((@{ id = $id; result = $res } | ConvertTo-Json -Compress -Depth 4))
    } elseif ($req.cmd -eq 'stream_stop') {
      $res = [VideoAudioWorker]::StopStream()
      [VideoAudioWorker]::WriteLineSafe((@{ id = $id; result = $res } | ConvertTo-Json -Compress -Depth 4))
    } elseif ($req.cmd -eq 'livecaptions') {
      $res = [VideoAudioWorker]::ReadLiveCaptions()
      [VideoAudioWorker]::WriteLineSafe((@{ id = $id; result = $res } | ConvertTo-Json -Compress -Depth 4))
    } elseif ($req.cmd -eq 'captions_ctrl') {
      if ($req.action -eq 'stop') {
        Get-Process -Name LiveCaptions -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
        [VideoAudioWorker]::WriteLineSafe((@{ id = $id; result = @{ ok = $true; running = $false } } | ConvertTo-Json -Compress))
      } else {
        $existing = Get-Process -Name LiveCaptions -ErrorAction SilentlyContinue
        if (-not $existing) { Start-Process -FilePath "$env:SystemRoot\System32\LiveCaptions.exe" }
        [VideoAudioWorker]::WriteLineSafe((@{ id = $id; result = @{ ok = $true; running = $true } } | ConvertTo-Json -Compress))
      }
    } else {
      [VideoAudioWorker]::WriteLineSafe((@{ id = $id; error = 'unknown cmd' } | ConvertTo-Json -Compress))
    }
  } catch {
    [VideoAudioWorker]::WriteLineSafe((@{ id = $req.id; error = $_.Exception.Message } | ConvertTo-Json -Compress))
  }
}
`;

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
      headers: { 'User-Agent': 'Undef/0.5.6' },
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
  let syncStrategy = ''; // '' | 'shazam' | 'browser-clock' | 'pinyin-live' | 'browser-cc' | 'asr-speech' | 'livecaptions'
  let track = null; // { title, artist, album, coverUrl, source, shazamId, liveMode }
  let lines = [];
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

  // Continuous 4.0s rolling audio ring buffer for zero-gap Pinyin live-concert lock
  const RING_MAX_SAMPLES = 16000 * 4;
  let ringChunks = []; // [{ samples: Int16Array, startedAt, endedAt, rms }]
  let ringTotalSamples = 0;
  let rollingRunning = false;
  let rollingToken = 0;
  let rollingBusy = false;
  let lastRollingDecodeMs = 0;
  let rollingShazamTried = false;
  let rollingSilentStreak = 0;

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
    return Boolean(browserCtx && now - browserCtx.receivedAt < 5500);
  }

  function clearRing() {
    ringChunks = [];
    ringTotalSamples = 0;
    rollingSilentStreak = 0;
    lastRollingDecodeMs = 0;
  }

  function appendRingChunk(samples, startedAt, endedAt, rms) {
    ringChunks.push({ samples, startedAt, endedAt, rms });
    ringTotalSamples += samples.length;
    while (ringTotalSamples > RING_MAX_SAMPLES && ringChunks.length > 1) {
      const drop = ringChunks.shift();
      ringTotalSamples -= drop.samples.length;
    }
  }

  function snapshotRing() {
    if (!ringChunks.length || !ringTotalSamples) return null;
    const out = new Int16Array(ringTotalSamples);
    let offset = 0;
    for (const c of ringChunks) {
      out.set(c.samples, offset);
      offset += c.samples.length;
    }
    return {
      samples: out,
      startedAt: ringChunks[0].startedAt,
      endedAt: ringChunks[ringChunks.length - 1].endedAt,
      durationSec: ringTotalSamples / 16000,
    };
  }

  function stopRollingLock() {
    rollingToken++;
    rollingRunning = false;
    rollingBusy = false;
    clearRing();
    if (typeof worker.stopStream === 'function') {
      worker.stopStream().catch(() => {});
    }
  }

  function stopAsrLoop() {
    asrLoopToken++;
    asrLoopRunning = false;
  }

  function clearMatch() {
    stopAsrLoop();
    stopRollingLock();
    track = null;
    lines = [];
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

  function anchorFromPinyinHit(hit, ringEndWallMs) {
    const idx = hit.index;
    const line = lines[idx];
    if (!line) return;
    const nextLine = idx + 1 < lines.length ? lines[idx + 1] : null;
    const lineDur = nextLine ? Math.max(1.2, Math.min(8.0, nextLine.time - line.time)) : 3.2;
    // The singer finished the matched syllables near `endRatio` of the 4s window ending at `ringEndWallMs`.
    // Anchor inside the matched line so it displays immediately and advances smoothly to the next line right on time!
    let lead = Math.min(2.2, Math.max(0.75, lineDur * 0.45)) + (1 - (hit.endRatio || 1)) * 1.6;
    if (nextLine) lead = Math.min(lead, Math.max(0.4, lineDur - 0.35));
    const targetPosAtEnd = Math.max(line.time + 0.05, line.time + lead);
    const currentEstimated = liveAnchored ? currentSongPos(true) : -999;

    // Avoid jarring backward jitter on the exact same line when already locked closely
    if (liveAnchored && idx === lastAlignedIdx && Math.abs(targetPosAtEnd - currentEstimated) < 1.8) {
      lastAlignedAtMs = Date.now();
      return;
    }

    baseSongPosSec = targetPosAtEnd;
    baseWallMs = ringEndWallMs || Date.now();
    pausedAtPosSec = null;
    lastPlaying = true;
    liveAnchored = true;
    lastAlignedIdx = idx;
    lastAlignedAtMs = Date.now();
  }

  async function processRollingSnapshot(token, gen) {
    if (closed || token !== rollingToken || gen !== contextGen || rollingBusy) return;
    if (mode !== 'lyrics' || syncStrategy !== 'pinyin-live' || !lines.length) return;
    const snap = snapshotRing();
    if (!snap || snap.durationSec < 1.4) return;

    rollingBusy = true;
    lastRollingDecodeMs = Date.now();
    try {
      // Optional one-shot Shazam check once ring reaches >= 3.6s (locks exact studio chorus clips immediately!)
      if (!rollingShazamTried && snap.durationSec >= 3.6 && !liveAnchored) {
        rollingShazamTried = true;
        recognizeFn(snap.samples, { timestampMs: snap.startedAt }).then(match => {
          if (closed || gen !== contextGen || mode !== 'lyrics' || !match?.matched) return;
          // Only trust Shazam offset if it matches the same song title (avoid cross-song false positives)
          const sameSong = !track?.title || norm(match.title).includes(norm(track.title)) || norm(track.title).includes(norm(match.title));
          if (sameSong && Number.isFinite(Number(match.offsetSec))) {
            baseSongPosSec = Math.max(0, Number(match.offsetSec));
            baseWallMs = snap.startedAt;
            pausedAtPosSec = null;
            liveAnchored = true;
            lastAlignedIdx = findLyricIndex(lines, currentSongPos(true));
            lastAlignedAtMs = Date.now();
          }
        }).catch(() => {});
      }

      if (!asr.isInstalled()) return;
      const rawText = await asr.transcribeInt16(snap.samples);
      if (closed || token !== rollingToken || gen !== contextGen || !rawText) return;

      const curIdx = liveAnchored ? findLyricIndex(lines, currentSongPos(true)) : lastAlignedIdx;
      const hit = alignRollingTextToLrc(rawText, lines, curIdx);
      if (hit) {
        anchorFromPinyinHit(hit, snap.endedAt);
      }
    } catch {
      // Never leak errors or raw garbled ASR words when official LRC is active
    } finally {
      rollingBusy = false;
    }
  }

  function onRollingChunk(chunk, token, gen) {
    if (closed || token !== rollingToken || gen !== contextGen) return;
    if (!chunk?.ok || !chunk.pcmBase64) return;
    // Pause decoding while browser video is paused or muted
    if (hasFreshBrowser() && (!browserCtx.playing || browserCtx.muted)) return;
    if (Number(chunk.rms) < 0.003) {
      rollingSilentStreak++;
      return;
    }
    rollingSilentStreak = 0;
    const raw = Buffer.from(chunk.pcmBase64, 'base64');
    const samples = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength >> 1);
    appendRingChunk(samples, chunk.startedAt || Date.now() - 800, chunk.endedAt || Date.now(), Number(chunk.rms) || 0);

    // Run fast (every 0.75s) before first lock for instant response; throttle to 1.5s once smoothly locked
    const minInterval = liveAnchored ? 1500 : 750;
    if (!rollingBusy && Date.now() - lastRollingDecodeMs >= minInterval) {
      processRollingSnapshot(token, gen).catch(() => {});
    }
  }

  function startRollingPinyinLock(gen) {
    if (closed || gen !== contextGen || rollingRunning) return;
    const token = ++rollingToken;
    rollingRunning = true;
    clearRing();

    if (typeof worker.startStream === 'function') {
      worker.startStream(800, chunk => onRollingChunk(chunk, token, gen)).catch(() => {
        if (token === rollingToken) {
          rollingRunning = false;
          startRollingFallbackLoop(token, gen);
        }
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
    const raw = await asr.transcribeInt16(int16Samples);
    if (!raw) return '';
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
        if (!hit?.title || closed || mode !== 'asr') return;
        const lr = await lookupLyrics(hit.title, hit.artist);
        if (!lr?.lines?.length) return;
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

  async function lookupLyrics(title, artist) {
    const key = norm(title) + '|' + norm(artist);
    const cached = lyricsCache.get(key);
    if (cached && Date.now() - cached.at < 30 * 60_000) return cached.value;
    const value = await lyricsFn(title, artist);
    if (lyricsCache.size > 64) lyricsCache.delete(lyricsCache.keys().next().value);
    lyricsCache.set(key, { value, at: Date.now() });
    return value;
  }

  async function loadSongForBrowser({ title, artist = '', isLiveOrCover = true, via = 'browser', durationSec = 0, currentTimeSec = 0, playing = true }, gen) {
    clearMatch();
    offsetDeltaSec = 0;
    lastError = '';
    mode = 'lyrics';
    syncStrategy = isLiveOrCover ? 'pinyin-live' : 'browser-clock';
    track = { title, artist, album: '', coverUrl: '', source: via, liveMode: Boolean(isLiveOrCover) };
    liveAnchored = false;
    lastPlaying = Boolean(playing);

    const lr = await lookupLyrics(title, artist);
    if (closed || gen !== contextGen) return;
    if (!lr?.lines?.length) {
      lastError = `未找到《${title}》的同步歌词`;
      track = { ...track, source: '' };
      if (browserCtx?.captionText) {
        mode = 'captions';
        syncStrategy = 'browser-cc';
        captionText = browserCtx.captionText;
        captionSource = 'browser-cc';
      } else {
        mode = 'unmatched';
      }
      return;
    }

    lines = lr.lines;
    const lrcEndSec = lines.at(-1)?.time || 0;
    // Direct browser-clock sync ONLY when it's a full studio/MV track whose duration matches the official song!
    const directClock = !isLiveOrCover && durationSec >= 60 && lrcEndSec > 0 && Math.abs(durationSec - lrcEndSec) <= 35;

    track = {
      title,
      artist,
      album: '',
      coverUrl: '',
      source: lr.source || via,
      liveMode: !directClock,
    };

    if (directClock) {
      syncStrategy = 'browser-clock';
      baseSongPosSec = Math.max(0, Number(currentTimeSec) || 0);
      baseWallMs = Date.now();
      pausedAtPosSec = playing ? null : baseSongPosSec;
      liveAnchored = true;
      lastAlignedIdx = findLyricIndex(lines, baseSongPosSec);
      return;
    }

    // Live concert / piano cover / short Douyin clip -> start continuous 0.8s rolling WASAPI + Pinyin alignment!
    syncStrategy = 'pinyin-live';
    liveAnchored = false;
    startRollingPinyinLock(gen);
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
      site, url, videoKey, title, desc, musicTitle, author, hashtags, mentions,
      captionText: caption, currentTime, duration, playing, muted, playbackRate, receivedAt: now,
    };
    lastPlaying = playing;

    if (switched) {
      lastBrowserVideoKey = videoKey;
      manualOverrideKey = '';
      contextGen++;
      const gen = contextGen;

      // Priority 1: Try extracting song metadata immediately from page DOM (< 0.01s!)
      const extracted = extractSongFromBrowserContext(browserCtx);
      if (extracted?.title) {
        await loadSongForBrowser({
          title: extracted.title,
          artist: extracted.artist,
          isLiveOrCover: extracted.isLiveOrCover,
          via: 'browser-' + extracted.via,
          durationSec: duration,
          currentTimeSec: currentTime,
          playing,
        }, gen);
        return buildState(null);
      }

      // Priority 0/2: Native verbatim CC subtitles (Bilibili CC / YouTube CC / <track>)
      clearMatch();
      offsetDeltaSec = 0;
      if (caption) {
        mode = 'captions';
        syncStrategy = 'browser-cc';
        captionText = caption;
        captionSource = 'browser-cc';
        return buildState(null);
      }

      mode = 'idle';
      if (autoRecognize && playing && !muted && !recognizing && now - lastRecognizeAt > 3500) {
        recognizeNow({ manual: false }).catch(() => {});
      }
      return buildState(null);
    }

    // Same video update:
    // 1. If a page initially had empty desc/metadata (SPA hydration) and now has a song title, pick it up!
    if (!track && !manualOverrideKey && (desc || musicTitle || title)) {
      const extracted = extractSongFromBrowserContext(browserCtx);
      if (extracted?.title) {
        contextGen++;
        await loadSongForBrowser({
          title: extracted.title,
          artist: extracted.artist,
          isLiveOrCover: extracted.isLiveOrCover,
          via: 'browser-' + extracted.via,
          durationSec: duration,
          currentTimeSec: currentTime,
          playing,
        }, contextGen);
        return buildState(null);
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

    // 3. Handle seek/pause in Pinyin live-concert mode cleanly
    if (mode === 'lyrics' && syncStrategy === 'pinyin-live') {
      if (seeked) {
        liveAnchored = false;
        lastAlignedIdx = -1;
        pausedAtPosSec = null;
        clearRing();
      }
      if (playing && !muted && !rollingRunning && lines.length) {
        startRollingPinyinLock(contextGen);
      }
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

  async function recognizeNow({ manual = false, durationMs = 4500 } = {}) {
    if (closed) return buildState(null);
    if (recognizing) return recognizing;
    recognizing = (async () => {
      lastRecognizeAt = Date.now();
      lastError = '';
      // If browser context already names a song and user hits manual re-sync, reload & re-lock cleanly
      if (manual && hasFreshBrowser()) {
        const extracted = extractSongFromBrowserContext(browserCtx);
        if (extracted?.title) {
          contextGen++;
          await loadSongForBrowser({
            title: extracted.title,
            artist: extracted.artist,
            isLiveOrCover: extracted.isLiveOrCover,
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
          clearMatch();
          track = {
            title: match.title,
            artist: match.artist || '',
            album: match.album || '',
            coverUrl: match.coverUrl || '',
            shazamId: match.shazamId || '',
            source: lr?.source || (match.plainLyrics?.length ? 'shazam' : ''),
            liveMode: false,
          };
          lines = synced;
          syncStrategy = 'shazam';
          baseSongPosSec = Math.max(0, Number(match.offsetSec) || 0);
          baseWallMs = Number(cap.startedAt) || (Date.now() - durationMs);
          pausedAtPosSec = null;
          lastPlaying = true;
          liveAnchored = true;
          mode = lines.length ? 'lyrics' : 'unmatched';
          if (!lines.length) lastError = `已识别《${match.title}》，暂未找到同步歌词`;
          return;
        }
        // Fallback 1: parse song title from SMTC if video title explicitly names a song
        const np = await media?.nowPlaying?.().catch(() => null);
        const parsed = extractSongFromTitle(np?.title);
        if (parsed?.title) {
          const lr = await lookupLyrics(parsed.title, parsed.artist);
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
          startAsrLoop();
          return;
        }
        // Fallback 3: Windows 11 Live Captions if running
        await pollLiveCaptions(true);
        clearMatch();
        mode = liveCaptionsRunning && captionText ? 'captions' : 'unmatched';
        if (mode === 'captions') syncStrategy = 'livecaptions';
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
    const freshBrowser = hasFreshBrowser();
    const isVideo = freshBrowser || isVideoMedia(np);
    const playing = freshBrowser
      ? Boolean(browserCtx.playing)
      : (np?.available ? Boolean(np.playing) : (mode === 'lyrics' && lastPlaying));
    const pos = mode === 'lyrics' && liveAnchored ? currentSongPos(playing) : 0;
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
      } else if (lines.length) {
        // Song LRC already loaded, waiting for Pinyin lock on live concert singing (NEVER show garbled ASR!)
        windowLines = lines.slice(0, 4).map((item, k) => ({
          index: k,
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

    return {
      active,
      mode,
      syncStrategy,
      anchored: liveAnchored,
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
    if (!freshBrowser && browserCtx && now - browserCtx.receivedAt > 8000) {
      if (syncStrategy === 'pinyin-live' || syncStrategy === 'browser-clock' || syncStrategy === 'browser-cc') {
        clearMatch();
        if (captionSource === 'browser-cc') { captionText = ''; captionSource = ''; }
        mode = 'idle';
      }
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
      if (captionSource === 'livecaptions') { captionText = ''; captionSource = ''; }
      if (mode === 'captions' && captionSource !== 'browser-cc') mode = 'idle';
    }
    return { ok: true, running: liveCaptionsRunning };
  }

  function close() {
    closed = true;
    stopAsrLoop();
    stopRollingLock();
    asr.close();
    worker.close();
  }

  return {
    getState,
    ingestBrowserContext,
    selectSong,
    recognizeNow,
    updateConfig,
    controlCaptions,
    installAsr,
    asrStatus: () => asr.status(),
    close,
  };
}
