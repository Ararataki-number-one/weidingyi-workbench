import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { crc32, deflateRawSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join, parse, sep } from 'node:path';
import { createNativeIslandAdapter } from '../adapters/native-island.mjs';
import { createNativeDeskboxAdapter } from '../adapters/native-deskbox.mjs';
import { createServer } from '../index.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'undef-native-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}
const save = (file, value) => writeFile(file, JSON.stringify(value));
const read = file => readFile(file, 'utf8');

test('Island patches TOML spans, preserving comments, unknown tables, multiline text and plugin overrides', async t => {
  const dir = await fixture(t);
  const configPath = join(dir, 'config.toml'), packagesIndexPath = join(dir, 'index.toml');
  const island = createNativeIslandAdapter({ configPath, packagesIndexPath, bundledDir: dir });
  const initial = await island.getState();
  assert.equal(initial.available, false);
  assert.equal(initial.config.scale_percent, 100);
  assert.deepEqual(initial.config.alert_sound, { enabled: true, volume: 80, default: 'chime' });
  const extra = '[shortcuts]\r\nopen = "Ctrl+#"\r\n[notification_sources]\r\nitems = [\r\n "x", # sample\r\n]\r\n';
  const multi = 'note = """\r\n[plugins.fake]\r\nenabled = false\r\n"""\r\n';
  await writeFile(configPath, '\uFEFF# host\r\nscale_percent = 100 # keep\r\n' + multi +
    'alert_sound = { volume = 20, other = "#" }\r\n' + extra +
    '[plugins."sample"]\r\ncustom = "keep"\r\n[plugins.unrelated]\r\nenabled = false\r\n');
  const payload = { name: '插件', description: 'demo', author: '作者', min_host: '0.4', tags: ['foo'], secret: 'omit' };
  const token = 'header.' + Buffer.from(JSON.stringify(payload)).toString('base64url') + '.sig';
  await writeFile(packagesIndexPath, '[records.sample.current]\nid = "sample"\nversion = "2.1"\nmanifest = "' + token +
    '"\n[records.old]\nid = "old"\n[records.bad.current]\nid = "bad"\nmanifest = "not-jwt"\n');
  await writeFile(join(dir, 'sample.lua'), '--[[\n==IslandPlugin==\n@id sample\n@name 示例\n@version 1\n@description Example\n@tags AI 系统\n==/IslandPlugin==\n]]');
  const before = await island.getState();
  assert.equal(before.installedPlugins[0].enabled, true);
  assert.equal(before.installedPlugins.length, 2);
  assert.equal(before.installedPlugins[1].name, 'bad');
  assert.equal(before.config.plugins.fake, undefined);
  const state = await island.updateConfig({ dock_position: 'free:0:10000', theme: 'plugin:sample', scale_percent: 125,
    monitor_policy: 'monitor:ABCDef12', alert_sound: { enabled: false, volume: 60 }, reduced_motion: 'always',
    plugins: { sample: { enabled: false }, fresh: { enabled: true } } });
  assert.deepEqual(state.installedPlugins[0], { id: 'sample', version: '2.1', name: '插件', description: 'demo',
    author: '作者', min_host: '0.4', tags: ['foo'], enabled: false });
  assert.equal(state.bundledPlugins[0].bundled, true);
  assert.equal(state.bundledPlugins[0].enabled, false);
  assert.deepEqual(state.bundledPlugins[0].tags, ['AI', '系统']);
  assert.equal(state.config.plugins.fresh.enabled, true);
  assert.equal(state.config.reduced_motion, 'always');
  assert.deepEqual(state.config.alert_sound, { enabled: false, volume: 60, default: 'chime' });
  const text = await read(configPath);
  for (const fragment of [extra, multi, 'custom = "keep"', 'other = "#"', 'scale_percent = 125 # keep',
    'reduced_motion = "reduced"', '[plugins.unrelated]\r\nenabled = false']) assert.ok(text.includes(fragment));
  for (const patch of [{ scale_percent: 151 }, { scale_percent: 101 }, { theme: 'plugin:bad\n#' },
    { monitor_policy: 'monitor:123' }, { dock_position: 'left:10001' }, { plugins: { 'a.b': { enabled: true } } },
    { plugins: { sample: { enabled: 'false' } } }, { auto_hide_delay_seconds: 11 }, { typo: true },
    { alert_sound: { volume: -1 } }, { alert_sound: { default: 'x"\n[extra]' } }]) {
    await assert.rejects(island.updateConfig(patch), { statusCode: 400 });
  }
  assert.equal(await read(configPath), text);
  assert.ok(!(await readdir(dir)).some(file => file.endsWith('.tmp')));
  await Promise.all([island.updateConfig({ fullscreen_hide: false }), island.updateConfig({ screenshot_hide: true })]);
  const config = (await island.getState()).config;
  assert.equal(config.fullscreen_hide, false);
  assert.equal(config.screenshot_hide, true);
});

test('Island NuShelf catalog follows the official search path, caches, refreshes and contains failures', async () => {
  let calls = 0, offline = false;
  const island = createNativeIslandAdapter({ fetchImpl: async (url, { signal }) => {
    calls++;
    assert.ok(signal);
    if (offline) throw new Error('private network detail');
    if (url.endsWith('/index.json')) return Response.json({ resources: [] });
    assert.ok(url.startsWith('https://island.nodelane.net/v3/search?'));
    return Response.json({ data: [{ id: 'hello' }], totalHits: 1 });
  } });
  const first = await island.getStoreCatalog();
  assert.equal(first.items[0].id, 'hello');
  assert.deepEqual(await island.getStoreCatalog(), first);
  assert.equal(calls, 2);
  offline = true;
  const failure = await island.getStoreCatalog({ force: true });
  assert.equal(calls, 3);
  assert.deepEqual(failure.items, []);
  assert.ok(failure.error && !failure.error.includes('private'));
});

test('DeskBox reads WinUI layout, boolean permissions and manifest metadata without private settings', async t => {
  const dir = await fixture(t);
  const adapter = createNativeDeskboxAdapter({ dataDir: dir, desktopPath: dir, packagedDir: dir });
  assert.equal((await adapter.getState()).installed, false);
  await save(join(dir, 'settings.json'), { widgetMaterialType: 'mica', widgetOpacity: 0.9, desktopOrganizationRules: [{}],
    clipboardSensitiveProtectionMode: 'strict', weatherKey: 'private', clipboard: 'private', desktopAutoOrganizationEnabled: true });
  await save(join(dir, 'widget-layout.json'), { layout: { widgets: [{ id: 'one', name: 'Example', widgetKind: 'Custom',
    isVisible: false, isCollapsed: true, isDisabled: false, positionMonitorDeviceName: 'display', state: 'private' }],
    featureWidgetEnabledStates: { Weather: true, extra: 'private' } } });
  await save(join(dir, 'widget-permissions.json'), { widgets: { one: { overrides: { http: true, execute: false, token: 'private' } } } });
  await mkdir(join(dir, 'widget'));
  await save(join(dir, 'widget', 'manifest.json'), { id: 'example', name: 'Example', version: '1', state: 'private' });
  const state = await adapter.getState();
  assert.equal(state.installed, true);
  assert.equal(state.settings.material, 'mica');
  assert.equal(state.settings.opacity, 0.9);
  assert.equal(state.settings.rulesCount, 1);
  assert.equal(state.widgets[0].monitor, 'display');
  assert.equal(state.widgets[0].visible, false);
  assert.deepEqual(state.widgets[0].permissions, { http: true, execute: false });
  assert.deepEqual(state.featureStates, { Weather: true });
  assert.equal(state.packagedWidgets[0].installedOnDesktop, true);
  assert.doesNotMatch(JSON.stringify(state), /private/);
});

test('Packaged DeskBox widgets read a compressed manifest without extracting the ZIP', async t => {
  const dir = await fixture(t);
  const raw = Buffer.from(JSON.stringify({ id: 'demo', name: '示例', version: '1', description: 'test' }));
  const data = deflateRawSync(raw), name = Buffer.from('manifest.json');
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc32(raw), 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(raw.length, 22);
  local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50);
  local.copy(central, 6, 4);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + data.length, 16);
  await writeFile(join(dir, 'demo.dbxwidget'), Buffer.concat([local, name, data, central, name, end]));
  const adapter = createNativeDeskboxAdapter({ dataDir: dir, desktopPath: dir, packagedDir: dir });
  assert.deepEqual((await adapter.getState()).packagedWidgets, [
    { id: 'demo', name: '示例', packageName: 'demo.dbxwidget', version: '1', description: 'test', installedOnDesktop: false },
  ]);
  assert.deepEqual(await readdir(dir), ['demo.dbxwidget']);
});

test('DeskBox read-only preview, preflight, no overwrite, restart, undo and retry after conflict', async t => {
  const dir = await fixture(t), targetPath = join(dir, 'desktop');
  const options = { dataDir: dir, desktopPath: targetPath, packagedDir: join(dir, 'packages') };
  const adapter = createNativeDeskboxAdapter(options);
  await mkdir(targetPath);
  const names = ['a.JPG', 'b.md', 'c.mjs', 'd.7z', 'e.mp3', 'f.unknown', '.hidden', 'x.part', 'y.tmp', 'z.crdownload', 'tool.lnk', 'desktop.ini'];
  for (const file of names) await writeFile(join(targetPath, file), file);
  await mkdir(join(targetPath, 'folder'));
  const plan = await adapter.planOrganize();
  assert.equal(plan.totalFiles, 6);
  assert.equal(plan.skippedCount, 7);
  assert.equal(plan.groups.length, 6);
  assert.equal((await adapter.planOrganize({ includeShortcuts: true })).totalFiles, 7);
  assert.equal((await readdir(targetPath)).length, names.length + 1);
  const moves = plan.groups.flatMap(group => group.files);
  const photo = moves.find(m => m.name === 'a.JPG');
  const folder = join(targetPath, '图片与设计');
  for (const bad of [
    { ...photo, from: join(dir, photo.name) }, { ...photo, to: join(dir, photo.name) },
    { ...photo, to: folder + sep + '..' + sep + 'other' + sep + photo.name },
    { ...photo, to: join(folder, 'inner', photo.name) },
    { from: join(targetPath, 'folder'), to: join(folder, 'folder') },
  ]) await assert.rejects(adapter.applyOrganize({ targetPath, moves: [moves[1], bad] }));
  await assert.rejects(adapter.planOrganize({ targetPath: parse(dir).root }));
  await symlink(dir, folder, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(adapter.applyOrganize({ targetPath, moves }));
  await unlink(folder);
  await mkdir(folder);
  await writeFile(photo.to, 'existing');
  const op = await adapter.applyOrganize({ targetPath, moves });
  assert.equal(op.movedCount, 6);
  assert.equal(await read(photo.to), 'existing');
  assert.equal(await read(join(folder, 'a (1).JPG')), photo.name);
  const next = createNativeDeskboxAdapter(options);
  assert.equal((await next.getState()).organizeHistory[0].opId, op.opId);
  await writeFile(photo.from, 'new');
  const doc = moves.find(m => m.name === 'b.md');
  await rename(doc.to, doc.to + '.saved');
  await writeFile(doc.to, 'different file');
  const partial = await next.undoOrganize({ opId: op.opId });
  assert.equal(partial.restoredCount, 4);
  assert.equal(partial.conflicts.length, 2);
  assert.equal(await read(photo.from), 'new');
  assert.equal(await read(doc.to), 'different file');
  await unlink(doc.to);
  await rename(doc.to + '.saved', doc.to);
  await unlink(photo.from);
  assert.equal((await next.undoOrganize()).restoredCount, 2);
  assert.equal((await next.getState()).organizeHistory[0].undone, true);
  for (const name of names) assert.equal(await read(join(targetPath, name)), name);
  assert.ok(!(await readdir(targetPath)).includes('文档与表格'));
  assert.deepEqual(await readdir(folder), ['a.JPG']);
});

async function hub(t, fetchImpl = async () => Response.json({ items: [{ id: 'sample' }] })) {
  const dir = await mkdtemp(join(tmpdir(), 'undef-http-'));
  const codexHome = join(dir, 'codex'), sessions = join(codexHome, 'sessions');
  await mkdir(sessions, { recursive: true });
  let iconsVisible = true;
  const server = createServer({ dataDir: dir, codexHome, antigravityHome: join(dir, 'ag'), background: false,
    nativeIsland: { configPath: join(dir, 'config.toml'), packagesIndexPath: join(dir, 'index.toml'), bundledDir: dir },
    nativeDeskbox: { dataDir: dir, desktopPath: sessions, packagedDir: dir,
      desktopIconsController: async desired => {
        if (typeof desired === 'boolean') iconsVisible = desired;
        return { supported: true, visible: iconsVisible };
      } },
    fetchImpl });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  async function api(path, body, expected = 200, headers = {}) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method: body ? (path.endsWith('/config') ? 'PATCH' : 'POST') : 'GET',
      headers: { Connection: 'close', 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }
  async function rollout(id, source, message) {
    await writeFile(join(sessions, 'rollout-' + id + '.jsonl'), [
      { type: 'session_meta', payload: { id, source } },
      { type: 'event_msg', payload: { type: 'user_message', message } },
    ].map(row => JSON.stringify(row)).join('\n'));
  }
  return { ...server.hub, api, rollout, sessions, codexHome };
}

test('Codex hides Guardian and subagent rollouts by default, including in the mixed feed', async t => {
  const { api, rollout, codex, codexHome } = await hub(t);
  await rollout('normal', 'cli', '###   hello\n  world');
  await rollout('review', 'cli', 'Guardian review of work');
  await rollout('xml', 'cli', '<guardian_review>\ninternal');
  await rollout('worker', { subagent: {} }, 'internal');
  await rollout('helper', 'subagent-task', 'internal');
  await rollout('indexed', 'cli', 'internal');
  await save(join(codexHome, 'session_index.jsonl'), { id: 'indexed', thread_name: 'Guardian review task' });
  const page = await codex.listSessions();
  assert.equal(page.hiddenSubagents, 5);
  assert.deepEqual(page.map(s => s.title), ['hello world']);
  assert.equal((await api('ai/sessions')).hiddenSubagents, 5);
  for (const query of ['includeSubagents=1', 'provider=codex&includeSubagents=1']) {
    assert.equal((await api('ai/sessions?' + query)).sessions.filter(s => s.isSubagent).length, 5);
  }
  const feed = await api('widgets/island-feed');
  assert.deepEqual(feed.sessions.map(s => s.id), ['normal']);
  assert.equal(feed.activeJob.id, '');
  assert.equal(feed.lastEvent.id, '');
});

test('Widget feed projects bounded titles, oldest running and latest terminal job, telemetry omits private data', async t => {
  const { api, db, rollout } = await hub(t);
  for (let i = 0; i < 6; i++) await rollout('s' + i, 'cli', '# example\n' + '图'.repeat(60));
  const active = db.createJob({ provider: 'antigravity', prompt: 'private prompt' });
  const finished = db.createJob({ provider: 'codex', prompt: 'private prompt' });
  db.createJob({ provider: 'codex', prompt: 'private prompt' });
  db.updateJob(finished.id, { status: 'failed', error: 'private error' });
  const feed = await api('widgets/island-feed');
  assert.equal(feed.sessions.length, 4);
  assert.ok(feed.sessions.every(s => [...s.title].length <= 36 && !/[\n#]/.test(s.title)));
  assert.equal(feed.activeJob.id, active.id);
  assert.equal(feed.lastEvent.id, finished.id);
  assert.equal(feed.lastEvent.status, 'failed');
  assert.equal((await api('widgets/island-feed')).lastEvent.id, finished.id);
  const telemetry = await api('widgets/telemetry');
  assert.equal(telemetry.activeAi, feed.ai.active);
  assert.equal(telemetry.runningJobs, 2);
  assert.equal(telemetry.weekTokens, 0);
  assert.deepEqual(Object.keys(telemetry).sort(), ['activeAi', 'cpu', 'estimatedUsd', 'gpu', 'memory',
    'meshcentral', 'network', 'runningJobs', 'todayTokens', 'tunnel', 'weekTokens']);
  assert.doesNotMatch(JSON.stringify([feed, telemetry]), /private|preview|clipboard|cwd|prompt|output/);
  await api('widgets/island-feed', undefined, 401, { 'X-Forwarded-For': '192.0.2.1' });
});

test('Island can abort an in-flight Antigravity dispatch by the active job id', async t => {
  const started = Promise.withResolvers();
  const { api, config, antigravity, db } = await hub(t, async (url, { signal }) => {
    if (!url.endsWith('/CreateConversation')) return Response.json({ conversations: [] });
    started.resolve();
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  config.antigravity = { lsAddress: '127.0.0.1:1', csrfToken: 'fixture' };
  const sending = antigravity.sendMessage({ prompt: 'example' });
  await started.promise;
  const { activeJob } = await api('widgets/island-feed');
  assert.equal(activeJob.provider, 'antigravity');
  assert.equal((await api('ai/jobs/' + activeJob.id + '/cancel', {})).status, 'cancelled');
  assert.equal((await sending).status, 'cancelled');
  assert.equal(db.getJob(activeJob.id).status, 'cancelled');
});

test('DeskBox style presets and desktop-icons toggle validate input and preserve unrelated settings', async t => {
  const dir = await fixture(t);
  let visible = true;
  const adapter = createNativeDeskboxAdapter({
    dataDir: dir,
    desktopPath: dir,
    packagedDir: dir,
    desktopIconsController: async desired => {
      if (typeof desired === 'boolean') visible = desired;
      return { supported: true, visible };
    },
  });
  await save(join(dir, 'settings.json'), { lastRunVersion: '1.6.5', customKeep: 'keep-me', widgetMaterialType: 'Mica' });
  const glass = await adapter.applyStylePreset({ preset: 'translucent-glass', opacity: 0.25 });
  assert.equal(glass.preset, 'translucent-glass');
  assert.equal(glass.settings.material, 'Solid');
  assert.equal(glass.settings.opacity, 0.25);
  assert.equal(glass.settings.corner, 'Square');
  assert.equal(glass.settings.layerMode, 'DesktopPinned');
  assert.equal(glass.settings.showHoverButtons, false);
  const raw = JSON.parse(await read(join(dir, 'settings.json')));
  assert.equal(raw.customKeep, 'keep-me');
  assert.equal(raw.theme, 'Dark');
  assert.equal(raw.widgetTitleAlignment, 'Center');
  await assert.rejects(adapter.applyStylePreset({ preset: 'unknown' }), { statusCode: 400 });
  await assert.rejects(adapter.applyStylePreset({ preset: 'translucent-glass', opacity: 2 }), { statusCode: 400 });
  assert.deepEqual(await adapter.getDesktopIconsState(), { supported: true, visible: true });
  assert.deepEqual(await adapter.setDesktopIconsVisible({ visible: false }), { supported: true, visible: false });
  await assert.rejects(adapter.setDesktopIconsVisible({ visible: 'no' }), { statusCode: 400 });
});

test('Native endpoints use isolated directories and dispatch only nonempty Windows clipboard text', async t => {
  const { api, deskbox, codex, antigravity, sessions } = await hub(t);
  assert.equal((await api('native/island/state')).config.theme, 'auto');
  assert.equal((await api('native/island/config', { theme: 'builtin' })).config.theme, 'builtin');
  await api('native/island/config', { theme: 'bad' }, 400);
  assert.equal((await api('native/island/store?force=1')).items[0].id, 'sample');
  assert.equal((await api('native/deskbox/state')).desktopPath, sessions);
  assert.deepEqual(await api('native/deskbox/desktop-icons'), { supported: true, visible: true });
  assert.deepEqual(await api('native/deskbox/desktop-icons', { visible: false }), { supported: true, visible: false });
  await api('native/deskbox/desktop-icons', { visible: 'nope' }, 400);
  assert.equal((await api('native/deskbox/preset', { preset: 'translucent-glass' })).settings.material, 'Solid');
  await api('native/deskbox/preset', { preset: 'nope' }, 400);
  await writeFile(join(sessions, 'hello.txt'), 'hello');
  const path = 'native/deskbox/organize/';
  const plan = await api(path + 'plan', {});
  const op = await api(path + 'apply', { targetPath: plan.targetPath, moves: plan.groups[0].files });
  assert.equal(op.movedCount, 1);
  assert.equal((await api(path + 'undo', { opId: op.opId })).restoredCount, 1);
  deskbox.readWindowsClipboard = async () => ' \n';
  await api('ai/send-clipboard', {}, 400);
  const calls = [];
  deskbox.readWindowsClipboard = async () => 'sample text';
  for (const [provider, adapter] of Object.entries({ codex, antigravity })) {
    adapter.sendMessage = async args => { calls.push({ provider, ...args }); return { status: 'running' }; };
  }
  await api('ai/send-clipboard', { provider: 'unknown' }, 400);
  assert.equal((await api('ai/send-clipboard', { cwd: sessions, prompt: 'ignore' })).status, 'running');
  await api('ai/send-clipboard', { provider: 'antigravity' });
  assert.deepEqual(calls, [{ provider: 'codex', prompt: 'sample text', cwd: sessions },
    { provider: 'antigravity', prompt: 'sample text', cwd: undefined }]);
});
