import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../index.mjs';
import { compareVersions, createUpdaterAdapter } from '../adapters/updater.mjs';
import pkg from '../../package.json' with { type: 'json' };

const repository = 'Ararataki-number-one/weidingyi-workbench';
const content = Buffer.from('offline update fixture');
const digest = createHash('sha256').update(content).digest('hex');
const names = ['weidingyi-desktop-setup.exe', 'weidingyi-desktop-portable.zip',
  'weidingyi-android-release.apk', 'weidingyi-android-debug.apk'];
const directory = join(tmpdir(), 'WeidingyiUpdate');
function release(tag = 'v' + pkg.version) {
  return {
    tag_name: tag, html_url: 'https://github.com/' + repository + '/releases/tag/' + tag,
    published_at: '2026-01-01T00:00:00Z', body: '发布说明',
    assets: [...names, names[0] + '.sig'].reverse().map(name => ({
      name, size: content.length, digest: 'sha256:' + digest.toUpperCase(),
      browser_download_url: 'https://github.com/' + repository + '/releases/download/' + tag + '/' + name,
    })),
  };
}
async function* chunks() {
  yield content.subarray(0, 5);
  yield content.subarray(5);
}
async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'update-test-'));
  const server = createServer({
    dataDir: dir, codexHome: dir, antigravityHome: dir, background: false,
    mockFetch: () => Response.json(release()), mockStream: chunks, mockDownload: chunks, ...options,
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  return { dir, request: (path, init) => fetch(base + path, init) };
}
function installer(t) {
  const version = '0.5.0-test.' + randomUUID();
  const path = join(directory, 'weidingyi-desktop-setup-' + version + '.exe');
  t.after(() => rm(path, { force: true }));
  return { version, path, mockFetch: () => Response.json(release('v' + version)) };
}

test('SemVer sorts numeric components, release and prerelease identifiers, ignoring build metadata', () => {
  assert.equal(compareVersions('v0.4.0', '0.4.0+build.7'), 0);
  const versions = ['0.4.1', '0.10.0', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.a',
    '1.0.0-beta.1', '1.0.0-beta.10', '1.0.0-rc.1', '1.0.0'];
  for (let i = 1; i < versions.length; i++) {
    assert.ok(compareVersions(versions[i], versions[i - 1]) > 0);
    assert.ok(compareVersions(versions[i - 1], versions[i]) < 0);
  }
});

test('Release cache shares metadata for ten minutes but compares each client separately', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let requests = 0;
  const { checkUpdate } = createUpdaterAdapter({ mockFetch(url, { headers }) {
    assert.equal(url, 'https://api.github.com/repos/' + repository + '/releases/latest');
    assert.equal(headers.Accept, 'application/vnd.github+json');
    assert.equal(headers['User-Agent'], 'weidingyi-workbench');
    requests++;
    return Response.json(release());
  } });
  const info = await checkUpdate();
  assert.equal(info.currentVersion, pkg.version);
  assert.equal(info.hasUpdate, false);
  assert.equal(info.notes, '发布说明');
  assert.equal(info.tag, 'v' + pkg.version);
  assert.equal(info.latestVersion, pkg.version);
  for (const [i, key] of ['windowsSetup', 'windowsPortable', 'androidRelease', 'androidDebug'].entries()) {
    const asset = info.assets[key];
    assert.equal(asset.name, names[i]);
    assert.ok(asset.url.endsWith('/' + names[i]));
    assert.equal(asset.size, content.length);
    assert.equal(asset.sha256, digest);
  }
  t.mock.timers.tick(599999);
  const mobile = await checkUpdate({ clientVersion: '0.3.0' });
  assert.equal(mobile.currentVersion, '0.3.0');
  assert.equal(mobile.hubVersion, pkg.version);
  assert.equal(mobile.hasUpdate, true);
  assert.equal(requests, 1);
  t.mock.timers.tick(1);
  await checkUpdate();
  assert.equal(requests, 2);
  await checkUpdate({ force: true });
  assert.equal(requests, 3);
});

test('Local Windows download streams SSE, verifies disk bytes and reuses only a matching file', async t => {
  const { version, path, mockFetch } = installer(t);
  let calls = 0;
  const { request } = await fixture(t, { mockFetch, mockDownload() { calls++; return chunks(); } });
  const events = await request('events', { signal: AbortSignal.timeout(8000) });
  const states = [];
  const read = async () => {
    let buffer = '';
    for await (const text of events.body.pipeThrough(new TextDecoderStream())) {
      const blocks = (buffer + text).split('\n\n');
      buffer = blocks.pop();
      for (const block of blocks) {
        if (!block.startsWith('event: updater_progress\n')) continue;
        const state = JSON.parse(block.split('data: ')[1]);
        states.push(state);
        if (state.status === 'ready') return;
      }
    }
  };
  const download = async () => (await request('updater/windows/download', { method: 'POST' })).json();
  const [result] = await Promise.all([download(), read()]);
  assert.equal(result.filePath, path);
  assert.equal(result.version, version);
  assert.equal(result.sha256Verified, true);
  assert.equal(result.sha256, digest);
  assert.deepEqual(await readFile(path), content);
  assert.ok(states.some(s => s.status === 'downloading' && s.percent > 0 && s.percent < 100));
  assert.equal(states.at(-2).status, 'verifying');
  assert.deepEqual(states.at(-1), result);
  assert.deepEqual(await (await request('updater/status')).json(), result);
  assert.deepEqual(await download(), result);
  assert.equal(calls, 1);
  await writeFile(path, Buffer.alloc(content.length));
  assert.deepEqual(await download(), result);
  assert.equal(calls, 2);
  assert.deepEqual(await readFile(path), content);
});

test('Tampered Windows bytes fail SHA-256, remove partial files and never become ready', async t => {
  const { version, mockFetch } = installer(t);
  const adapter = createUpdaterAdapter({ mockFetch, mockDownload: () => Buffer.alloc(content.length) });
  await assert.rejects(adapter.downloadWindowsInstaller(), /SHA-256/);
  const state = adapter.getDownloadState();
  assert.equal(state.status, 'error');
  assert.equal(state.sha256Verified, false);
  assert.equal(state.filePath, '');
  assert.ok(!(await readdir(directory)).some(name => name.includes(version)));
});

test('Malformed digests block automatic installation before download', async () => {
  const data = release();
  data.assets.find(a => a.name === names[0]).digest = 'sha256:1234';
  let downloads = 0;
  const adapter = createUpdaterAdapter({ mockFetch: () => Response.json(data), mockDownload() { downloads++; } });
  await assert.rejects(adapter.downloadWindowsInstaller(), /SHA-256/);
  assert.equal(downloads, 0);
});

test('APK relay forwards streamed bytes and release headers, allowing only known asset keys', async t => {
  const { request } = await fixture(t, { mockStream(url) {
    assert.ok(url.endsWith('/' + names[2]));
    return chunks();
  } });
  const path = 'updater/download?asset=';
  for (const key of ['constructor', 'android', '../unknown', ''])
    assert.equal((await request(path + key)).status, 400);
  const response = await request(path + 'android-release');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'application/vnd.android.package-archive');
  assert.equal(response.headers.get('Content-Disposition'), 'attachment; filename="' + names[2] + '"');
  assert.equal(response.headers.get('Content-Length'), String(content.length));
  assert.equal(response.headers.get('X-Weidingyi-Sha256'), digest);
  assert.equal(response.headers.get('X-Weidingyi-Version'), pkg.version);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), content);
});

test('Relay cancellation reaches the upstream before the next chunk arrives', { timeout: 5000 }, async t => {
  const aborted = Promise.withResolvers();
  const { request } = await fixture(t, { async *mockStream(url, { signal }) {
    signal.addEventListener('abort', () => aborted.resolve(), { once: true });
    yield content.subarray(0, 5);
    await aborted.promise;
  } });
  const response = await request('updater/download?asset=android-debug');
  const reader = response.body.getReader();
  assert.equal((await reader.read()).value.length, 5);
  await reader.cancel();
  await aborted.promise;
});

test('Every remote updater route requires pairing and Windows downloads remain local-only', async t => {
  const { request } = await fixture(t);
  const headers = { 'X-Forwarded-For': '192.0.2.4' };
  const path = 'updater/windows/download';
  for (const route of ['updater/check', 'updater/status', 'updater/download?asset=android-release', path]) {
    const method = route === path ? 'POST' : 'GET';
    assert.equal((await request(route, { headers, method })).status, 401);
  }
  headers.Authorization = 'Bearer ' + (await (await request('auth/pairing')).json()).token;
  assert.equal((await request(path, { method: 'POST', headers })).status, 403);
  const info = await (await request('updater/check?force=1&clientVersion=0.3.0', { headers })).json();
  assert.equal(info.hasUpdate, true);
  assert.equal(info.currentVersion, '0.3.0');
  assert.equal((await request('updater/download?asset=android-release', { headers })).status, 200);
});

test('Codex usage keeps the high-water mark through decreases and duplicate totals', async t => {
  const { dir, request } = await fixture(t);
  await mkdir(join(dir, 'sessions'), { recursive: true });
  const rows = [100, 60, 80, 100, 125, 125].map(total_tokens => JSON.stringify({
    timestamp: new Date().toISOString(), type: 'event_msg',
    payload: { type: 'token_count', info: { total_token_usage: { total_tokens } } },
  }));
  await writeFile(join(dir, 'sessions', 'rollout-test.jsonl'), rows.join('\n'));
  assert.equal((await (await request('ai/usage/7d')).json()).weekTokens, 125);
});
