import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import net from 'node:net';
import { networkInterfaces } from 'node:os';
import path from 'node:path';

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status, statusCode: status });
}

const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const powershell = path.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// The script is constant. User text (including the explicitly requested terminal
// command) travels separately on stdin. Bound stdout and stderr together.
export function runPowerShell(script, {
  input = '', cwd, maxBytes = 65536, timeoutMs = 10000, binary = false, signal,
} = {}) {
  signal?.throwIfAborted();
  if (process.platform !== 'win32') fail('Windows PowerShell is required', 501);
  const source = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    '[Console]::InputEncoding = [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
    script,
  ].join('\r\n');
  const args = ['-NoProfile', '-NoLogo', '-NonInteractive', '-Sta', '-OutputFormat', 'Text',
    '-EncodedCommand', Buffer.from(source, 'utf16le').toString('base64')];
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.ANTIGRAVITY_CSRF_TOKEN;
    const child = spawn(powershell, args, { shell: false, windowsHide: true, cwd, env });
    let remaining = maxBytes, timedOut = false, truncated = false, stopping = false;
    const stdout = [], stderr = [];
    function stop() {
      if (stopping) return;
      stopping = true;
      if (child.exitCode === null && child.pid) {
        const kill = spawn(path.join(system32, 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
          { windowsHide: true, stdio: 'ignore', timeout: 1500 });
        kill.once('error', () => child.kill());
        kill.once('close', () => child.kill());
      }
      // A detached descendant may have inherited the pipes.
      child.stdout.destroy();
      child.stderr.destroy();
      child.stdin.destroy();
    }
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    signal?.addEventListener('abort', stop, { once: true });
    const collect = parts => chunk => {
      if (stopping) return;
      parts.push(chunk.subarray(0, remaining));
      remaining -= chunk.length;
      if (remaining < 0) { truncated = true; stop(); }
    };
    child.stdout.on('data', collect(stdout));
    child.stderr.on('data', collect(stderr));
    child.stdin.on('error', () => {}); // EPIPE when the script fails before consuming stdin
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', exitCode => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      const bytes = Buffer.concat(stdout);
      // A cut UTF-8 sequence could otherwise expand past the byte budget.
      function decode(buffer) {
        return new TextDecoder().decode(buffer, { stream: truncated });
      }
      resolve({ stdout: binary ? bytes : decode(bytes),
        stderr: decode(Buffer.concat(stderr)), exitCode, timedOut, truncated });
    });
    child.stdin.end(input, 'utf8');
  });
}

const screenshotScript = String.raw`
Add-Type -AssemblyName System.Drawing,System.Windows.Forms
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$full = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
try {
  $capture = [System.Drawing.Graphics]::FromImage($full)
  $capture.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
  $factor = [Math]::Min(1.0, 1440.0 / [Math]::Max($bounds.Width, $bounds.Height))
  $small = New-Object System.Drawing.Bitmap([int]($factor*$bounds.Width), [int]($factor*$bounds.Height))
  $graphics = [System.Drawing.Graphics]::FromImage($small)
  $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $graphics.DrawImage($full, 0, 0, $small.Width, $small.Height)
  $stream = New-Object System.IO.MemoryStream
  $small.Save($stream, [System.Drawing.Imaging.ImageFormat]::Jpeg)
  $stream.WriteTo([Console]::OpenStandardOutput())
} finally {
  foreach ($item in @($stream,$graphics,$small,$capture,$full)) { if ($item) { $item.Dispose() } }
}
`;

const services = [
  ['meshcentral', 'MeshCentral', 'meshCentralUrl'],
  ['quickdesk', 'QuickDesk', 'quickDeskUrl'],
  ['glances', 'Glances', 'glancesUrl'],
  ['farfield', 'Farfield', 'farfieldUrl'],
  ['porta', 'Porta', 'portaUrl'],
  ['ttyd', 'ttyd', 'ttydUrl'],
];

// Use literal addresses only. An arbitrary DNS name could change between
// validation and connection. WHATWG parsing canonicalizes IPv4/IPv6 first.
export function validateSidecarUrl(value, hubPort) {
  let url;
  try { url = new URL(value); } catch { fail('Invalid sidecar URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    fail('Expected a sidecar HTTP(S) base URL without credentials, query or fragment');
  }
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  const host = url.hostname;
  const [a, b] = host.split('.').map(Number);
  const ipv4 = /^\d+\.\d+\.\d+\.\d+$/.test(host)
    && (host === '127.0.0.1' || a === 10 || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127));
  if (!ipv4 && host !== '[::1]' && !/^\[f[cd][\da-f]{2}:/i.test(host)) {
    fail('Sidecars require localhost, a private IP or a Tailscale IP', 403);
  }
  if (Number(url.port || (url.protocol === 'https:' ? 443 : 80)) === Number(hubPort)) {
    const address = host.replace(/^\[|\]$/g, '');
    if (host === '127.0.0.1' || host === '[::1]' ||
      Object.values(networkInterfaces()).flat().some(item => item.address === address)) {
      fail('Sidecar cannot point to the Hub', 403);
    }
  }
  return url;
}

function proxyTarget(base, suffix) {
  const split = suffix.indexOf('?');
  const raw = split < 0 ? suffix : suffix.slice(0, split);
  let decoded = raw;
  // Reject encoded slashes, dot segments, nested escapes and backslashes
  // before the upstream server has a chance to decode paths differently.
  try { decoded = decodeURIComponent(raw); } catch { fail('Malformed proxy path'); }
  if (/[%\\\x00-\x1f]|\/\/|(?:^|\/)\.{1,2}(?:\/|$)/.test(decoded) || /%2f/i.test(raw)) {
    fail('Invalid proxy path', 403);
  }
  const url = new URL(base);
  url.pathname = base.pathname.replace(/\/$/, '') + '/' + raw.replace(/^\//, '');
  if (split >= 0) url.search = suffix.slice(split);
  url.searchParams.delete('token');
  return url;
}

async function checkedScript(script, input) {
  const result = await runPowerShell(script, { input });
  if (result.exitCode !== 0 || result.timedOut) fail('Windows could not perform the action', 503);
  return { ok: true };
}

export function createRemoteAdapter({ config, deskbox, db, getPort = () => config.port }) {
  let cached, expires = 0, capture;
  async function captureScreenshot() {
    if (Date.now() < expires) return cached;
    capture ??= runPowerShell(screenshotScript, { binary: true, maxBytes: 8 * 1024 * 1024 })
      .then(({ stdout, exitCode, timedOut, truncated }) => {
        if (exitCode || timedOut || truncated || stdout[0] !== 255 || stdout[1] !== 216) {
          fail('Screenshot unavailable. Check that an interactive Windows desktop is active.', 503);
        }
        cached = stdout;
        expires = Date.now() + 250;
        return stdout;
      }).finally(() => { capture = undefined; });
    return capture;
  }

  const inputScript = String.raw`
Add-Type -AssemblyName System.Windows.Forms
Add-Type -Namespace SymInput -Name Native -MemberDefinition @'
using System;
using System.Runtime.InteropServices;

[StructLayout(LayoutKind.Sequential)]
public struct INPUT {
  public uint type;
  public InputUnion u;
}
[StructLayout(LayoutKind.Explicit)]
public struct InputUnion {
  [FieldOffset(0)] public KEYBDINPUT ki;
  [FieldOffset(0)] public MOUSEINPUT mi;
}
[StructLayout(LayoutKind.Sequential)]
public struct MOUSEINPUT {
  public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
}
[StructLayout(LayoutKind.Sequential)]
public struct KEYBDINPUT {
  public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
}
public static class Win32 {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

  public static void SendText(string text) {
    foreach (char c in text) {
      INPUT[] inputs = new INPUT[2];
      inputs[0].type = 1;
      inputs[0].u.ki.wVk = 0;
      inputs[0].u.ki.wScan = (ushort)c;
      inputs[0].u.ki.dwFlags = 0x0004; // KEYEVENTF_UNICODE
      inputs[1].type = 1;
      inputs[1].u.ki.wVk = 0;
      inputs[1].u.ki.wScan = (ushort)c;
      inputs[1].u.ki.dwFlags = 0x0004 | 0x0002; // KEYEVENTF_UNICODE | KEYEVENTF_KEYUP
      SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
    }
  }
  public static void TapKey(byte vk, byte mod1, byte mod2) {
    if (mod1 != 0) keybd_event(mod1, 0, 0, UIntPtr.Zero);
    if (mod2 != 0) keybd_event(mod2, 0, 0, UIntPtr.Zero);
    keybd_event(vk, 0, 0, UIntPtr.Zero);
    keybd_event(vk, 0, 2, UIntPtr.Zero);
    if (mod2 != 0) keybd_event(mod2, 0, 2, UIntPtr.Zero);
    if (mod1 != 0) keybd_event(mod1, 0, 2, UIntPtr.Zero);
  }
}
'@
$raw = [Console]::In.ReadToEnd()
$req = $raw | ConvertFrom-Json
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
if ($null -ne $req.x -and $null -ne $req.y) {
  $px = $b.X + [int][Math]::Round([Math]::Max(0.0, [Math]::Min(1.0, [double]$req.x)) * ($b.Width - 1))
  $py = $b.Y + [int][Math]::Round([Math]::Max(0.0, [Math]::Min(1.0, [double]$req.y)) * ($b.Height - 1))
  [SymInput.Win32]::SetCursorPos($px, $py) | Out-Null
}
switch ($req.type) {
  'move' { }
  'click' {
    [SymInput.Win32]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
    [SymInput.Win32]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
  }
  'double_click' {
    [SymInput.Win32]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
    [SymInput.Win32]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 60
    [SymInput.Win32]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
    [SymInput.Win32]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
  }
  'right_click' {
    [SymInput.Win32]::mouse_event(0x0008, 0, 0, 0, [UIntPtr]::Zero)
    [SymInput.Win32]::mouse_event(0x0010, 0, 0, 0, [UIntPtr]::Zero)
  }
  'scroll' {
    $d = [int]$req.delta
    [SymInput.Win32]::mouse_event(0x0800, 0, 0, $d, [UIntPtr]::Zero)
  }
  'text' {
    [SymInput.Win32]::SendText([string]$req.text)
  }
  'key' {
    [SymInput.Win32]::TapKey([byte]$req.vk, [byte]$req.mod1, [byte]$req.mod2)
  }
}
`;

  const KEY_MAP = {
    Win: [0x5B, 0, 0], Esc: [0x1B, 0, 0], Enter: [0x0D, 0, 0], Backspace: [0x08, 0, 0],
    Tab: [0x09, 0, 0], Space: [0x20, 0, 0], Delete: [0x2E, 0, 0],
    Up: [0x26, 0, 0], Down: [0x28, 0, 0], Left: [0x25, 0, 0], Right: [0x27, 0, 0],
    Home: [0x24, 0, 0], End: [0x23, 0, 0], PgUp: [0x21, 0, 0], PgDn: [0x22, 0, 0],
    'Alt+Tab': [0x09, 0x12, 0], 'Alt+F4': [0x73, 0x12, 0], 'Win+D': [0x44, 0x5B, 0],
    'Ctrl+C': [0x43, 0x11, 0], 'Ctrl+V': [0x56, 0x11, 0], 'Ctrl+A': [0x41, 0x11, 0],
    'Ctrl+Z': [0x5A, 0x11, 0], 'Ctrl+S': [0x53, 0x11, 0], 'Ctrl+W': [0x57, 0x11, 0],
  };

  async function sendInput({ type, x, y, delta, key, text } = {}) {
    if (!['click', 'double_click', 'right_click', 'move', 'scroll', 'key', 'text'].includes(type)) {
      fail('Unsupported input type');
    }
    const payload = { type };
    if (x != null || y != null) {
      if (!Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) fail('Invalid coordinates');
      payload.x = Math.max(0, Math.min(1, Number(x)));
      payload.y = Math.max(0, Math.min(1, Number(y)));
    }
    if (type === 'scroll') {
      const n = Number(delta ?? -240);
      if (!Number.isFinite(n)) fail('Invalid scroll delta');
      payload.delta = Math.max(-2400, Math.min(2400, Math.round(n)));
    }
    if (type === 'text') {
      if (typeof text !== 'string' || !text.length || text.length > 2048 || text.includes('\0')) {
        fail('Invalid text input');
      }
      payload.text = text;
    }
    if (type === 'key') {
      const spec = KEY_MAP[key];
      if (!spec) fail('Unsupported shortcut key');
      [payload.vk, payload.mod1, payload.mod2] = spec;
    }
    await checkedScript(inputScript, JSON.stringify(payload));
    expires = 0; // Invalidate screenshot cache so next frame reflects the click immediately
    return { ok: true };
  }

  async function execCommand({ command, cwd = config.workspaceRoot || process.cwd(), timeoutMs = 20000 }) {
    if (typeof command !== 'string' || !command.trim() || command.includes('\0')) fail('Command required');
    if (Buffer.byteLength(command) > 65536) fail('Command too large', 413);
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || /^[\\/]{2}/.test(cwd)) fail('Invalid working directory');
    const location = await realpath(cwd).catch(() => null);
    if (!location || /^[\\/]{2}/.test(location) || !(await stat(location)).isDirectory()) {
      fail('Expected an existing local working directory');
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) fail('Invalid command timeout');
    const started = Date.now();
    let result;
    try {
      result = await runPowerShell('& ([ScriptBlock]::Create([Console]::In.ReadToEnd()))\nif ($LASTEXITCODE) {exit $LASTEXITCODE}', {
        input: command, cwd: location, timeoutMs: Math.min(60000, timeoutMs),
      });
      return { ...result, durationMs: Date.now() - started };
    } finally {
      // Terminal commands and output can contain credentials. Keep only a
      // fingerprint plus completion metadata in the persistent audit trail.
      db.audit({ action: 'remote.exec', cwd: location,
        commandHash: createHash('sha256').update(command).digest('hex'),
        exitCode: result?.exitCode ?? null, timedOut: result?.timedOut ?? false,
        truncated: result?.truncated ?? false, durationMs: Date.now() - started });
    }
  }

  async function runAction({ action, payload = {} }) {
    switch (action) {
      case 'clipboard_pull': return { ok: true, text: await deskbox.readWindowsClipboard() };
      case 'clipboard_push':
        await deskbox.writeWindowsClipboard(payload?.text);
        return { ok: true, text: payload.text };
      case 'open_url': {
        let url;
        try { url = new URL(payload?.url); } catch { fail('Invalid URL'); }
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) fail('Expected HTTP(S) URL');
        return checkedScript('Start-Process -FilePath ([Console]::In.ReadToEnd())', url.href);
      }
      case 'lock':
        return checkedScript('& "$env:SystemRoot\\System32\\rundll32.exe" user32.dll,LockWorkStation');
      case 'media_play_pause':
      case 'media_next':
      case 'volume_mute': {
        const key = { media_play_pause: 179, media_next: 176, volume_mute: 173 }[action];
        return checkedScript(`
Add-Type -Namespace SymHub -Name Media -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, System.UIntPtr extra);'
[SymHub.Media]::keybd_event(${key}, 0, 0, [UIntPtr]::Zero)
[SymHub.Media]::keybd_event(${key}, 0, 2, [UIntPtr]::Zero)`);
      }
      default: fail('Unsupported remote action');
    }
  }

  async function getSidecarStatus() {
    return Promise.all(services.map(async ([id, name, key]) => {
      const url = config.sidecars?.[key] || '';
      const item = { id, name, url, configured: Boolean(url), reachable: false, status: null, embedUrl: null };
      if (!url) return item;
      try {
        const base = validateSidecarUrl(url, getPort());
        item.embedUrl = '/proxy/' + id + '/';
        const response = await fetch(base, { redirect: 'manual', signal: AbortSignal.timeout(1200) });
        item.reachable = true;
        item.status = response.status;
        await response.body?.cancel();
      } catch { /* Optional service, absent or not yet running. */ }
      return item;
    }));
  }

  async function proxy(req, res, service, suffix = '') {
    const key = services.find(([id]) => id === service.toLowerCase())?.[2];
    if (!key || !config.sidecars?.[key]) fail('Sidecar not configured', 404);
    const base = validateSidecarUrl(config.sidecars[key], getPort());
    const url = proxyTarget(base, suffix);
    const method = req.method;
    if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) fail('Method not allowed', 405);
    if (req.headers['service-worker']) fail('Sidecars cannot register service workers', 403);
    // Allowlist both directions. Never pass credentials, Host, cookies, CORS,
    // Forwarded headers, hub tokens, or the upstream Content-Encoding to fetch.
    const headers = {};
    for (const key of ['accept', 'content-type', 'range', 'if-none-match', 'if-modified-since']) {
      if (req.headers[key]) headers[key] = req.headers[key];
    }
    let body;
    if (!['GET', 'HEAD'].includes(method)) {
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 8 * 1024 * 1024) fail('Proxy body too large', 413);
        chunks.push(chunk);
      }
      body = Buffer.concat(chunks);
    }
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const upstream = await fetch(url, { method, headers, body, redirect: 'manual',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]) })
      .catch(() => fail('Sidecar unavailable', 502));
    // Keep sidecar documents isolated from the Hub origin and its APIs.
    res.setHeader('Content-Security-Policy', "sandbox allow-scripts allow-forms; frame-ancestors 'self'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    for (const key of ['content-type', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
      if (upstream.headers.has(key)) res.setHeader(key, upstream.headers.get(key));
    }
    if (upstream.status >= 300 && upstream.status < 400 && upstream.headers.has('location')) {
      await upstream.body?.cancel();
      const next = new URL(upstream.headers.get('location'), url);
      const prefix = base.pathname.replace(/\/$/, '');
      if (next.origin !== base.origin || (next.pathname !== prefix && !next.pathname.startsWith(prefix + '/'))) {
        fail('Blocked sidecar redirect', 502);
      }
      res.setHeader('Location', '/proxy/' + service + (next.pathname.slice(prefix.length) || '/') + next.search);
      res.writeHead(upstream.status).end();
      return;
    }
    res.writeHead(upstream.status);
    if (upstream.body) {
      for await (const chunk of upstream.body) {
        await new Promise((resolve, reject) => res.write(chunk, error => error ? reject(error) : resolve()));
      }
    }
    res.end();
  }

  function proxyUpgrade(req, socket, head, service, suffix = '') {
    try {
      const key = services.find(([id]) => id === service.toLowerCase())?.[2];
      if (!key || !config.sidecars?.[key]) { socket.destroy(); return; }
      const base = validateSidecarUrl(config.sidecars[key], getPort());
      const url = proxyTarget(base, suffix);
      if (url.protocol !== 'http:') { socket.destroy(); return; }
      const port = Number(url.port || 80);
      const upstream = net.connect(port, url.hostname, () => {
        const lines = [
          `GET ${url.pathname}${url.search} HTTP/1.1`,
          `Host: ${url.host}`,
          'Connection: Upgrade',
          'Upgrade: websocket',
        ];
        for (const h of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol', 'sec-websocket-extensions']) {
          if (req.headers[h]) lines.push(`${h}: ${req.headers[h]}`);
        }
        upstream.write(lines.join('\r\n') + '\r\n\r\n');
        if (head?.length) upstream.write(head);
        socket.pipe(upstream);
        upstream.pipe(socket);
      });
      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
    } catch {
      socket.destroy();
    }
  }

  async function smokeTest() {
    const statuses = await getSidecarStatus();
    const configured = statuses.filter(s => s.configured).length;
    const reachable = statuses.filter(s => s.reachable).length;
    const supported = process.platform === 'win32';
    const ready = supported && (await stat(powershell).catch(() => null))?.isFile();
    return { passed: Boolean(ready) || !supported, status: ready ? 'ok' : 'degraded',
      detail: (ready ? 'PowerShell available' : 'Windows features unavailable') +
        ', ' + reachable + '/' + configured + ' configured sidecars reachable' };
  }

  return { captureScreenshot, sendInput, execCommand, runAction, getSidecarStatus, proxy, proxyUpgrade, smokeTest };
}
