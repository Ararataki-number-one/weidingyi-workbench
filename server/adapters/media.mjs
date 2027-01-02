import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const empty = Object.freeze({
  available: false, playing: false, title: '', artist: '', positionSec: 0, durationSec: 0, volume: 65,
});

// Use the default multimedia render endpoint. The unused COM methods preserve vtable order.
const audio = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Audio {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class Devices {}
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface Enumerator {
    void EnumAudioEndpoints();
    void GetDefaultAudioEndpoint(int flow, int role, out Device device);
  }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface Device {
    void Activate(ref Guid iid, int context, IntPtr args, [MarshalAs(UnmanagedType.IUnknown)] out object obj);
  }
  [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface Volume {
    void RegisterControlChangeNotify();
    void UnregisterControlChangeNotify();
    void GetChannelCount();
    void SetMasterVolumeLevel();
    void SetMasterVolumeLevelScalar(float level, IntPtr id);
    void GetMasterVolumeLevel();
    void GetMasterVolumeLevelScalar(out float level);
  }
  public static int Level(int value) {
    Device device;
    ((Enumerator)new Devices()).GetDefaultAudioEndpoint(0, 1, out device);
    Guid iid = typeof(Volume).GUID;
    object obj;
    device.Activate(ref iid, 23, IntPtr.Zero, out obj);
    Volume output = (Volume)obj;
    if (value >= 0) output.SetMasterVolumeLevelScalar(value / 100f, IntPtr.Zero);
    float level;
    output.GetMasterVolumeLevelScalar(out level);
    return (int)Math.Round(level * 100);
  }
}
'@
`;

const smtc = String.raw`
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation' + [char]96 + '1'
} | Select-Object -First 1
function Wait-Result($operation, [Type]$type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
  $task.GetAwaiter().GetResult()
}
$fgProcName = ''
try {
  Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class FgWin { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); }' -ErrorAction SilentlyContinue
  $h = [FgWin]::GetForegroundWindow()
  if ($h -ne [IntPtr]::Zero) {
    [uint32]$fpid = 0
    [void][FgWin]::GetWindowThreadProcessId($h, [ref]$fpid)
    if ($fpid -gt 0) { $fgProcName = (Get-Process -Id $fpid -ErrorAction SilentlyContinue).ProcessName }
  }
} catch {}
$managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime]
$manager = Wait-Result ($managerType::RequestAsync()) $managerType
$allSessions = @($manager.GetSessions())
$session = $null
if ($allSessions.Count -gt 1) {
  $playingSessions = @($allSessions | Where-Object { $_.GetPlaybackInfo().PlaybackStatus.ToString() -eq 'Playing' })
  if ($playingSessions.Count -gt 0) {
    if ($fgProcName) {
      $session = $playingSessions | Where-Object { $_.SourceAppUserModelId -match [regex]::Escape($fgProcName) } | Select-Object -First 1
    }
    if (!$session) {
      # Prefer active browser or native player over background msedgewebview2 loops
      $session = $playingSessions | Where-Object { $_.SourceAppUserModelId -notmatch 'msedgewebview2' } | Select-Object -First 1
    }
    if (!$session) { $session = $playingSessions[0] }
  }
}
if (!$session) { $session = $manager.GetCurrentSession() }
`;

const read = smtc + String.raw`
if (!$session) { 'null'; exit }
$properties = Wait-Result ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType=WindowsRuntime])
$info = $session.GetPlaybackInfo()
$line = $session.GetTimelineProperties()
$duration = [Math]::Max(0.0, ($line.EndTime - $line.StartTime).TotalSeconds)
$pos = ($line.Position - $line.StartTime).TotalSeconds
$playing = $info.PlaybackStatus.ToString() -eq 'Playing'
if ($playing -and $line.LastUpdatedTime.Year -gt 1970) {
  $rate = if ($null -eq $info.PlaybackRate) { 1 } else { $info.PlaybackRate }
  $pos += ([DateTimeOffset]::Now - $line.LastUpdatedTime).TotalSeconds * $rate
}
$cover = ''
if ($properties.Thumbnail) {
  try {
    $stream = Wait-Result ($properties.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType=WindowsRuntime])
    if ($stream.Size -gt 0 -and $stream.Size -le 2097152) {
      $reader = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType=WindowsRuntime]::new($stream.GetInputStreamAt(0))
      $size = Wait-Result ($reader.LoadAsync([uint32]$stream.Size)) ([uint32])
      $bytes = New-Object byte[] $size
      $reader.ReadBytes($bytes)
      $cover = [Convert]::ToBase64String($bytes)
    }
  } catch {}
}
$volume = 65
try {
` + audio + String.raw`
  $volume = [Audio]::Level(-1)
} catch {}
@{available=$true; playing=$playing; title=[string]$properties.Title; artist=[string]$properties.Artist
  album=[string]$properties.AlbumTitle; appId=[string]$session.SourceAppUserModelId
  positionSec=[Math]::Max(0.0,[Math]::Min($duration,$pos))
  durationSec=$duration; volume=$volume; coverBase64=$cover; coverMime=[string]$stream.ContentType
} | ConvertTo-Json -Compress
`;

async function powershell(script) {
  const code = "$ErrorActionPreference='Stop'\n[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)\n" + script;
  const { stdout } = await run('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand',
    Buffer.from(code, 'utf16le').toString('base64'),
  ], { windowsHide: true, timeout: 6500, maxBuffer: 4 * 1024 * 1024 });
  return JSON.parse(stdout.trim());
}

const methods = { play_pause: 'TryTogglePlayPauseAsync', next: 'TrySkipNextAsync', prev: 'TrySkipPreviousAsync' };
async function controlWindows({ action, volume }) {
  if (process.platform !== 'win32') return false;
  if (action === 'volume') {
    const level = await powershell(audio + '[Audio]::Level(' + volume + ')');
    return { ok: true, volume: level };
  }
  return powershell(smtc + `
if (!$session) { 'false'; exit }
Wait-Result ($session.${methods[action]}()) ([bool]) | ConvertTo-Json`);
}

export function createMediaAdapter({ mockMedia } = {}) {
  let cached, expires = 0, pending, revision = 0;
  async function nowPlaying() {
    if (Date.now() < expires) return cached;
    if (pending) return pending;
    const start = revision;
    pending = Promise.resolve().then(() => {
      if (typeof mockMedia === 'function') return mockMedia();
      if (mockMedia) return mockMedia.nowPlaying();
      if (process.platform === 'win32') return powershell(read);
    }).then(value => value ? { ...empty, ...value } : empty).catch(() => empty)
      .then(value => {
        if (start === revision) {
          cached = value;
          expires = Date.now() + 2000;
        }
        return value;
      }).finally(() => { pending = null; });
    return pending;
  }
  async function control(body) {
    const { action, volume } = body;
    if (typeof action !== 'string' || Object.keys(body).some(key => !['action', 'volume'].includes(key)) ||
        (action === 'volume' ? !Number.isInteger(volume) || volume < 0 || volume > 100
          : !Object.hasOwn(methods, action) || Object.hasOwn(body, 'volume'))) {
      throw Object.assign(new Error('Invalid media action or volume'), { statusCode: 400 });
    }
    let result;
    try {
      result = await (mockMedia ? mockMedia.control(body) : controlWindows(body));
    } catch { result = false; }
    if (!result || result.ok === false)
      throw Object.assign(new Error('Media control unavailable'), { statusCode: 503 });
    revision++;
    expires = 0;
    await pending;
    return result === true ? { ok: true } : result;
  }
  return { nowPlaying, control };
}
