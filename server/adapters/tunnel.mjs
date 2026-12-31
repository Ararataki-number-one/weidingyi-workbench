import { spawn, execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';

const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const candidates = [
  process.env.CLOUDFLARED_EXE,
  path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'cloudflared', 'cloudflared.exe'),
  path.join(process.env.ProgramFiles || 'C:\\Program Files', 'cloudflared', 'cloudflared.exe'),
  'cloudflared',
].filter(Boolean);

async function resolveCloudflared() {
  for (const item of candidates) {
    if (item === 'cloudflared') {
      const ok = await new Promise(resolve => {
        execFile('cloudflared', ['--version'], { windowsHide: true, timeout: 3000 }, err => resolve(!err));
      });
      if (ok) return 'cloudflared';
    } else if ((await stat(item).catch(() => null))?.isFile()) {
      return item;
    }
  }
  return null;
}

export function createTunnelAdapter({ getPort, emit = () => {}, dataDir } = {}) {
  let child = null;
  let publicUrl = null;
  let hostname = null;
  let mode = 'quick';
  let startedAt = null;
  let lastError = null;
  let starting = null;
  let exePath = null;

  function status() {
    return {
      installed: Boolean(exePath),
      running: Boolean(child && child.exitCode === null),
      ready: Boolean(publicUrl),
      mode,
      publicUrl,
      hostname,
      startedAt,
      error: lastError,
    };
  }

  function killTree(proc) {
    if (!proc || proc.exitCode !== null || !proc.pid) return;
    if (process.platform === 'win32') {
      const kill = spawn(path.join(system32, 'taskkill.exe'), ['/PID', String(proc.pid), '/T', '/F'], {
        windowsHide: true, stdio: 'ignore', timeout: 2000,
      });
      kill.once('error', () => proc.kill());
    } else {
      proc.kill('SIGTERM');
    }
  }

  async function detect() {
    exePath = await resolveCloudflared();
    return Boolean(exePath);
  }

  let retryTimer = null;
  let wantAuto = false;

  function scheduleRetry() {
    if (!wantAuto || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (wantAuto && !publicUrl && !starting) start({ auto: true }).catch(() => {});
    }, 20000);
    retryTimer.unref?.();
  }

  async function start(options = {}) {
    if (options.auto) wantAuto = true;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    if (child && child.exitCode === null && publicUrl) return status();
    if (starting) return starting;
    starting = (async () => {
      exePath = exePath || await resolveCloudflared();
      if (!exePath) {
        lastError = '未检测到 cloudflared，请先安装 Cloudflare.cloudflared';
        throw Object.assign(new Error(lastError), { statusCode: 503 });
      }
      stop({ keepAuto: true });
      const target = `http://127.0.0.1:${getPort()}`;
      lastError = null;
      publicUrl = null;
      hostname = null;
      startedAt = new Date().toISOString();

      // Prefer a pre-configured Cloudflare Named Tunnel (permanent HTTPS domain, zero 429 limits)
      // when data/tunnel.json exists or options.tunnelName + options.hostname are passed.
      let namedCfg = options?.tunnelName && options?.hostname ? options : null;
      if (!namedCfg && dataDir) {
        try {
          const { readFileSync } = await import('node:fs');
          const parsed = JSON.parse(readFileSync(path.join(dataDir, 'tunnel.json'), 'utf8'));
          if (parsed?.configPath && parsed?.hostname && parsed?.tunnelName) namedCfg = parsed;
        } catch {}
      }

      const args = namedCfg
        ? ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--config', namedCfg.configPath, 'run', namedCfg.tunnelName]
        : ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', target];
      mode = namedCfg ? 'named' : 'quick';

      const proc = spawn(exePath, args, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child = proc;

      const found = await new Promise((resolve, reject) => {
        let settled = false;
        let tail = '';
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          lastError = 'Cloudflare 隧道启动超时，稍后将自动重试';
          stop({ keepAuto: true });
          scheduleRetry();
          reject(Object.assign(new Error(lastError), { statusCode: 504 }));
        }, 25000);

        const onData = chunk => {
          const text = chunk.toString('utf8');
          tail = (tail + text).slice(-4000);
          if (namedCfg && /Registered tunnel connection/i.test(text) && !settled) {
            settled = true;
            clearTimeout(timer);
            hostname = String(namedCfg.hostname).toLowerCase();
            publicUrl = 'https://' + hostname;
            emit('state_update', { key: 'tunnel', value: status() });
            resolve(publicUrl);
            return;
          }
          const m = !namedCfg && text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
          if (m && !settled) {
            settled = true;
            clearTimeout(timer);
            publicUrl = m[0];
            hostname = new URL(publicUrl).hostname.toLowerCase();
            emit('state_update', { key: 'tunnel', value: status() });
            resolve(publicUrl);
          }
        };
        proc.stdout.on('data', onData);
        proc.stderr.on('data', onData);
        proc.once('error', err => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          lastError = err.message;
          reject(Object.assign(new Error(lastError), { statusCode: 503 }));
        });
        proc.once('exit', code => {
          const wasMine = child === proc;
          if (wasMine) {
            child = null;
            publicUrl = null;
            hostname = null;
            emit('state_update', { key: 'tunnel', value: status() });
            if (wantAuto) scheduleRetry();
          }
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            lastError = `cloudflared exited (${code}): ${tail.trim().slice(-240)}`;
            reject(Object.assign(new Error(lastError), { statusCode: 503 }));
          }
        });
      });

      return { ...status(), publicUrl: found };
    })().finally(() => { starting = null; });
    return starting;
  }

  function stop({ keepAuto = false } = {}) {
    if (!keepAuto) {
      wantAuto = false;
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    }
    if (child) {
      const proc = child;
      child = null;
      publicUrl = null;
      hostname = null;
      startedAt = null;
      killTree(proc);
      emit('state_update', { key: 'tunnel', value: status() });
    }
    return status();
  }

  async function smokeTest() {
    const ok = await detect();
    return {
      passed: ok,
      status: ok ? 'ok' : 'degraded',
      detail: ok
        ? (publicUrl ? `Tunnel live: ${publicUrl}` : `cloudflared ready (${exePath})`)
        : 'cloudflared not found',
    };
  }

  detect().catch(() => {});

  return {
    status,
    start,
    stop,
    close: stop,
    smokeTest,
    getHostname: () => hostname,
    getPublicUrl: () => publicUrl,
  };
}
