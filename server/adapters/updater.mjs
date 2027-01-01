import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import pkg from '../../package.json' with { type: 'json' };

const repository = 'Ararataki-number-one/weidingyi-workbench';
const latestUrl = 'https://api.github.com/repos/' + repository + '/releases/latest';
const headers = { 'User-Agent': 'weidingyi-workbench', Accept: 'application/vnd.github+json' };
const apk = 'application/vnd.android.package-archive';
const assetsByKey = new Map([
  ['windows-setup', ['windowsSetup', 'weidingyi-desktop-setup.exe', 'application/octet-stream']],
  ['windows-portable', ['windowsPortable', 'weidingyi-desktop-portable.zip', 'application/zip']],
  ['android-release', ['androidRelease', 'weidingyi-android-release.apk', apk]],
  ['android-debug', ['androidDebug', 'weidingyi-android-debug.apk', apk]],
]);
const error = (message, statusCode = 502) => Object.assign(new Error(message), { statusCode });
const versionPattern = /^v?(\d+)\.(\d+)\.(\d+)(?:-([a-z0-9-]+(?:\.[a-z0-9-]+)*))?(?:\+[a-z0-9-]+(?:\.[a-z0-9-]+)*)?$/i;

export function compareVersions(a, b) {
  const left = versionPattern.exec(a), right = versionPattern.exec(b);
  if (!left || !right) throw error('版本号格式无效', 400);
  for (let i = 1; i <= 3; i++) {
    const x = BigInt(left[i]), y = BigInt(right[i]);
    if (x !== y) return x > y ? 1 : -1;
  }
  if (!left[4] || !right[4]) return Number(!left[4]) - Number(!right[4]);
  const x = left[4].split('.'), y = right[4].split('.');
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    const xn = /^\d+$/.test(x[i]), yn = /^\d+$/.test(y[i]);
    if (xn !== yn) return xn ? -1 : 1;
    if (!xn) return x[i] > y[i] ? 1 : -1;
    const diff = BigInt(x[i]) - BigInt(y[i]);
    if (diff) return diff > 0 ? 1 : -1;
  }
  return x.length - y.length;
}

const windows = process.platform === 'win32';
const systemTool = name => windows ? join(process.env.SystemRoot, 'System32', name + '.exe') : name;
let registryProxy = '';
let registryProxyAt = 0;
let registryProxyPromise;
async function readRegistryProxy() {
  const { stdout } = await promisify(execFile)(systemTool('reg'), [
    'query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
  ], { windowsHide: true, timeout: 3000 });
  if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(stdout)) return '';
  const value = stdout.match(/ProxyServer\s+REG_SZ\s+(.+)/i)?.[1].trim() || '';
  const proxy = value.match(/(?:^|;)\s*https\s*=\s*([^;]+)/i)?.[1]
    || value.match(/(?:^|;)\s*http\s*=\s*([^;]+)/i)?.[1]
    || (value.includes('=') ? '' : value);
  return !proxy || proxy.includes('://') ? proxy.trim() : 'http://' + proxy.trim();
}

async function getProxy() {
  const env = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
  if (env || !windows) return env;
  // Refresh Windows system proxy periodically so boot-time startups before a
  // proxy client enables ProxyEnable never stay pinned to direct connections.
  if (Date.now() - registryProxyAt < 10_000) return registryProxy;
  registryProxyPromise ??= readRegistryProxy().catch(() => '').then(value => {
    registryProxy = value;
    registryProxyAt = Date.now();
    return value;
  }).finally(() => { registryProxyPromise = null; });
  return registryProxyPromise;
}

// Stream stdout with backpressure. EOF alone does not imply a successful curl exit.
async function* curl(url, proxy, signal, metadata) {
  const args = ['-q', '-f', '-L', '-sS', '--proto', '=https', '--connect-timeout', '15',
    '-A', headers['User-Agent']];
  if (proxy) args.push('-x', proxy);
  if (metadata) args.push('-H', 'Accept: ' + headers.Accept);
  const child = spawn(systemTool('curl'), [...args, url], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], signal,
  });
  const done = once(child, 'close').then(([code]) => code === 0, () => false);
  try {
    yield* child.stdout;
    if (!await done) throw error('从 GitHub 下载失败，请检查网络或代理');
  } finally {
    if (child.exitCode === null && !child.killed) child.kill();
  }
}

async function request(url, signal, metadata, mock) {
  if (!mock) {
    const proxy = await getProxy();
    signal.throwIfAborted();
    if (proxy || (windows && !metadata)) return curl(url, proxy, signal, metadata);
  }
  const response = await (mock || fetch)(url, {
    headers: metadata ? headers : { 'User-Agent': headers['User-Agent'] }, signal,
  });
  if (response.ok === false) {
    await response.body?.cancel();
    throw error('GitHub 请求失败（HTTP ' + response.status + '）');
  }
  if (metadata && mock && !response.body) return [JSON.stringify(response.json ? await response.json() : response)];
  if (Buffer.isBuffer(response)) return [response];
  return response.body ?? response;
}

function parseRelease(release) {
  const tag = release.tag_name;
  if (typeof tag !== 'string' || tag.length > 100 || !versionPattern.test(tag))
    throw error('发布版本号无效');
  const assets = {};
  for (const [key, name] of assetsByKey.values()) {
    const asset = release.assets?.find(a => a.name === name);
    if (!asset) { assets[key] = null; continue; }
    const { browser_download_url: url, size, digest } = asset;
    if (!url?.startsWith('https://github.com/' + repository + '/releases/download/')
        || !Number.isSafeInteger(size) || size <= 0) throw error('发布文件信息无效');
    assets[key] = { name, url, size, sha256: /^sha256:([a-f0-9]{64})$/i.exec(digest)?.[1].toLowerCase() || null };
  }
  return { latestVersion: tag.replace(/^v/i, ''), tag, publishedAt: release.published_at,
    releaseUrl: release.html_url, notes: release.body || '', assets, checkedAt: new Date().toISOString() };
}

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

const idle = { status: 'idle', version: '', percent: 0, downloadedBytes: 0, totalBytes: 0,
  filePath: '', sha256: '', sha256Verified: false, error: '' };

export function createUpdaterAdapter({ emit = () => {}, mockFetch, mockDownload, mockStream } = {}) {
  const currentVersion = pkg.version;
  let cached, checking, downloading, state = idle;
  const getDownloadState = () => ({ ...state });
  function progress(patch) {
    state = { ...state, ...patch };
    emit('updater_progress', getDownloadState());
    return getDownloadState();
  }

  async function readRelease(signal) {
    try {
      const body = await request(latestUrl, signal, true, mockFetch);
      cached = parseRelease(await json(body));
      return cached;
    } catch (cause) {
      if (cause.statusCode) throw cause;
      throw error('无法获取 GitHub 发布信息，请检查网络或代理');
    }
  }

  async function latest(force, signal) {
    if (!force && cached && Date.now() - Date.parse(cached.checkedAt) < 600_000) return cached;
    const timeout = AbortSignal.timeout(20_000);
    // A relay must be cancellable independently of shared UI requests.
    if (signal) return readRelease(AbortSignal.any([signal, timeout]));
    return checking ??= readRelease(timeout).finally(() => { checking = null; });
  }

  async function checkUpdate({ force = false, clientVersion } = {}) {
    const baseVersion = clientVersion || currentVersion;
    if (baseVersion.length > 100 || !versionPattern.test(baseVersion)) throw error('客户端版本号无效', 400);
    const release = await latest(force);
    return { currentVersion: baseVersion, hubVersion: currentVersion, ...release,
      hasUpdate: compareVersions(release.latestVersion, baseVersion) > 0, download: getDownloadState() };
  }

  async function download(force) {
    progress({ ...idle, status: 'downloading' });
    let part;
    try {
      const { latestVersion: version, assets } = await latest(force);
      const asset = assets.windowsSetup;
      if (!asset) throw error('此版本没有 Windows 安装包', 404);
      if (!asset.sha256) throw error('缺少有效的 SHA-256 摘要，已拒绝安装');
      const dir = join(tmpdir(), 'WeidingyiUpdate');
      await mkdir(dir, { recursive: true, mode: 0o700 });
      if (!(await lstat(dir)).isDirectory()) throw error('更新目录无效');
      const safeVersion = version.replace(/[^a-z0-9.-]/gi, '_');
      const filePath = join(dir, 'weidingyi-desktop-setup-' + safeVersion + '.exe');
      const ready = { status: 'ready', filePath, sha256Verified: true, percent: 100, downloadedBytes: asset.size };
      progress({ version, totalBytes: asset.size, sha256: asset.sha256 });
      const existing = await lstat(filePath).catch(e => {
        if (e.code !== 'ENOENT') throw e;
      });
      if (!force && existing?.isFile() && existing.size === asset.size && await sha256(filePath) === asset.sha256)
        return progress(ready);

      const signal = AbortSignal.timeout(30 * 60_000);
      const source = await request(asset.url, signal, false, mockDownload);
      part = filePath + '.' + randomUUID() + '.part';
      let downloadedBytes = 0;
      await pipeline(source, async function* (chunks) {
        for await (const chunk of chunks) {
          downloadedBytes += chunk.byteLength;
          if (downloadedBytes > asset.size) throw error('安装包大小异常，已拒绝安装');
          const percent = Math.floor(downloadedBytes * 100 / asset.size);
          if (percent !== state.percent) progress({ downloadedBytes, percent });
          yield chunk;
        }
      }, createWriteStream(part, { flags: 'wx', mode: 0o600 }), { signal });
      progress({ status: 'verifying', downloadedBytes });
      if (await sha256(part) !== asset.sha256 || downloadedBytes !== asset.size)
        throw error('安装包 SHA-256 校验失败，已拒绝安装');
      await rename(part, filePath);
      return progress(ready);
    } catch (cause) {
      if (part) await rm(part, { force: true }).catch(() => {});
      const failure = cause.statusCode ? cause : error('下载安装包失败，请检查网络和磁盘空间');
      progress({ status: 'error', error: failure.message });
      throw failure;
    }
  }

  function downloadWindowsInstaller({ force = false } = {}) {
    return downloading ??= download(force).finally(() => { downloading = null; });
  }

  async function proxyAssetDownload(req, res, assetKey) {
    const entry = assetsByKey.get(assetKey);
    if (!entry) throw error('未知的更新文件', 400);
    const [key, name, type] = entry;
    const controller = new AbortController();
    const abort = () => controller.abort();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60_000)]);
    req.once('aborted', abort);
    res.once('close', abort);
    try {
      const { latestVersion, assets } = await latest(false, signal);
      const asset = assets[key];
      if (!asset) throw error('当前版本没有此文件', 404);
      const source = await request(asset.url, signal, false, mockStream);
      let sent = 0;
      for await (const chunk of source) {
        signal.throwIfAborted();
        if (sent + chunk.byteLength > asset.size) throw error('更新文件大小异常');
        if (!sent) res.writeHead(200, {
          'Content-Type': type, 'Content-Disposition': 'attachment; filename="' + name + '"',
          'Content-Length': asset.size, 'X-Weidingyi-Sha256': asset.sha256 || '',
          'X-Weidingyi-Version': latestVersion, 'X-Accel-Buffering': 'no',
        });
        sent += chunk.byteLength;
        if (!res.write(chunk)) await once(res, 'drain', { signal });
      }
      if (sent !== asset.size) throw error('更新文件不完整');
      res.end();
    } catch (cause) {
      if (res.destroyed) return;
      throw cause.statusCode ? cause : error('更新文件传输失败');
    } finally {
      abort();
      req.off('aborted', abort);
      res.off('close', abort);
    }
  }

  return { checkUpdate, getDownloadState, downloadWindowsInstaller, proxyAssetDownload };
}
