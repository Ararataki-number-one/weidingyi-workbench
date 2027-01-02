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
