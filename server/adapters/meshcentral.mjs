import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';

const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');

function sidecarRoot() {
  return process.env.MESHCENTRAL_DIR ||
    (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'SymHub', 'sidecars', 'meshcentral') : '');
}

export function createMeshCentralAdapter({ emit = () => {}, port = 4430 } = {}) {
  let child = null;
  let running = false;
  let ready = false;
  let installed = false;
  let startedAt = null;
  let lastError = null;
  let starting = null;
  const localUrl = `http://127.0.0.1:${port}`;

  function status() {
    return {
      installed,
      running: Boolean(child && child.exitCode === null) || ready,
      ready,
      url: localUrl,
      embedUrl: '/proxy/meshcentral/',
      startedAt,
      error: lastError,
    };
  }

  async function detect() {
    const dir = sidecarRoot();
    if (!dir) { installed = false; return false; }
    const entry = path.join(dir, 'node_modules', 'meshcentral', 'meshcentral.js');
    installed = Boolean((await stat(entry).catch(() => null))?.isFile());
    return installed;
  }

  async function probe() {
    try {
      const res = await fetch(localUrl, { redirect: 'manual', signal: AbortSignal.timeout(1200) });
      await res.body?.cancel();
      ready = res.status >= 200 && res.status < 500;
      return ready;
    } catch {
      ready = false;
      return false;
    }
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

  async function start() {
    if (await probe()) {
      running = true;
      return status();
    }
    if (starting) return starting;
    starting = (async () => {
      if (!(await detect())) {
        lastError = 'MeshCentral sidecar 未安装';
        return status();
      }
      const dir = sidecarRoot();
      const entry = path.join(dir, 'node_modules', 'meshcentral', 'meshcentral.js');
      const dataPath = path.join(dir, 'meshcentral-data');
      lastError = null;
      startedAt = new Date().toISOString();

      const proc = spawn(process.execPath, [entry, '--datapath', dataPath], {
        cwd: dir,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child = proc;
      running = true;

      let tail = '';
      const capture = chunk => { tail = (tail + chunk.toString('utf8')).slice(-2000); };
      proc.stdout.on('data', capture);
      proc.stderr.on('data', capture);
      proc.once('exit', code => {
        if (child === proc) {
          child = null;
          running = false;
          ready = false;
          if (code && code !== 0) lastError = `MeshCentral exited (${code}): ${tail.trim().slice(-200)}`;
          emit('state_update', { key: 'meshcentral', value: status() });
        }
      });

      for (let i = 0; i < 60; i++) {
        if (!child || child.exitCode !== null) break;
        if (await probe()) {
          lastError = null;
          emit('state_update', { key: 'meshcentral', value: status() });
          return status();
        }
        await new Promise(r => setTimeout(r, 500));
      }
      if (!ready && !lastError) lastError = 'MeshCentral 正在初始化，请稍候片刻刷新';
      emit('state_update', { key: 'meshcentral', value: status() });
      return status();
    })().finally(() => { starting = null; });
    return starting;
  }

  const probeTimer = setInterval(() => {
    if (installed && !ready && child && child.exitCode === null) {
      probe().then(ok => {
        if (ok) {
          lastError = null;
          emit('state_update', { key: 'meshcentral', value: status() });
        }
      }).catch(() => {});
    }
  }, 5000).unref();

  function stop() {
    clearInterval(probeTimer);
    if (child) {
      const proc = child;
      child = null;
      running = false;
      ready = false;
      startedAt = null;
      killTree(proc);
      emit('state_update', { key: 'meshcentral', value: status() });
    }
    return status();
  }

  detect().then(ok => { if (ok) probe().catch(() => {}); }).catch(() => {});

  return { status, detect, probe, start, stop, close: stop };
}
