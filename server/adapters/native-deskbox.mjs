import { randomUUID } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { copyFile, link, lstat, mkdir, readFile, readdir, realpath, rmdir, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { root, writeJson } from '../config.mjs';
import { runPowerShell } from './remote.mjs';

const windows = process.platform === 'win32';
const categories = new Map();
for (const [category, extensions] of Object.entries({
  图片与设计: 'png jpg jpeg webp gif svg psd fig bmp ico heic',
  文档与表格: 'pdf doc docx xls xlsx ppt pptx md txt csv rtf epub',
  代码与配置: 'js mjs ts tsx py rs cs kt java go c cpp h json yaml yml toml xml html css sql sh ps1',
  压缩与安装包: 'zip 7z rar tar gz exe msi apk iso dmg',
  音视频媒体: 'mp4 mkv mov avi webm mp3 wav flac m4a ogg',
})) for (const ext of extensions.split(' ')) categories.set('.' + ext, category);
const folders = new Set([...categories.values(), '其他文件']);
const categoryOf = name => categories.get(extname(name).toLowerCase()) || '其他文件';

function reject(message, statusCode = 400) {
  throw Object.assign(new Error(message), { statusCode });
}
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const scalar = v => ['boolean', 'number', 'string'].includes(typeof v) ? v : null;
const flags = data => Object.fromEntries(Object.entries(object(data) ? data : {}).filter(([, v]) => typeof v === 'boolean'));
const parseJson = text => JSON.parse(text.replace(/^\uFEFF/, ''));
async function info(file, options) {
  try { return await lstat(file, options); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}
async function identity(file) {
  const stat = await info(file, { bigint: true });
  return stat?.isFile() ? [stat.dev, stat.ino, stat.birthtimeNs].join(':') : null;
}
async function jsonFile(file) {
  const stat = await info(file);
  if (!stat) return null;
  if (!stat.isFile() || stat.size > 32 * 1024 * 1024) reject('无法安全读取 DeskBox 数据');
  return parseJson(await readFile(file, 'utf8'));
}

const STYLE_PRESETS = Object.freeze({
  'translucent-glass': Object.freeze({
    theme: 'Dark',
    widgetMaterialType: 'Solid',
    widgetOpacity: 0.22,
    widgetMaterialIntensity: 0.28,
    widgetCornerPreference: 'Square',
    widgetBorderColorMode: 'Neutral',
    widgetBorderStyle: 'Thin',
    widgetForegroundMode: 'Light',
    widgetForegroundColor: '#F5F5F5',
    widgetTextShadowEnabled: true,
    widgetTitleIconMode: 'Hidden',
    widgetTitleAlignment: 'Center',
    widgetLayerMode: 'DesktopPinned',
    keepWidgetsVisibleOnShowDesktop: true,
    widgetCollapseBehavior: 'Expanded',
    interactiveWidgetChromeMode: 'Standard',
    showHoverButtons: false,
    hideShortcutArrowOverlay: false,
  }),
  'frosted-acrylic': Object.freeze({
    theme: 'Dark',
    widgetMaterialType: 'Acrylic',
    widgetOpacity: 0.32,
    widgetMaterialIntensity: 0.32,
    widgetCornerPreference: 'Square',
    widgetBorderColorMode: 'Neutral',
    widgetBorderStyle: 'Thin',
    widgetForegroundMode: 'Light',
    widgetForegroundColor: '#F5F5F5',
    widgetTextShadowEnabled: true,
    widgetTitleIconMode: 'Hidden',
    widgetTitleAlignment: 'Center',
    widgetLayerMode: 'DesktopPinned',
    keepWidgetsVisibleOnShowDesktop: true,
    widgetCollapseBehavior: 'Expanded',
    interactiveWidgetChromeMode: 'Standard',
    showHoverButtons: false,
    hideShortcutArrowOverlay: false,
  }),
  'default-mica': Object.freeze({
    theme: 'System',
    widgetMaterialType: 'Mica',
    widgetOpacity: 0.8,
    widgetMaterialIntensity: 0.65,
    widgetCornerPreference: 'Round',
    widgetBorderColorMode: 'Neutral',
    widgetBorderStyle: 'Thin',
    widgetForegroundMode: 'FollowTheme',
    widgetTextShadowEnabled: false,
    widgetTitleIconMode: 'Color',
    widgetTitleAlignment: 'Left',
    widgetLayerMode: 'Dynamic',
    keepWidgetsVisibleOnShowDesktop: true,
    widgetCollapseBehavior: 'Expanded',
    interactiveWidgetChromeMode: 'Standard',
    showHoverButtons: true,
    hideShortcutArrowOverlay: true,
  }),
});

function displaySettings(s) {
  const names = {
    material: 'widgetMaterialType', opacity: 'widgetOpacity', corner: 'widgetCornerPreference',
    layerMode: 'widgetLayerMode', titleAlignment: 'widgetTitleAlignment',
    titleIconMode: 'widgetTitleIconMode', textShadow: 'widgetTextShadowEnabled',
    showHoverButtons: 'showHoverButtons',
    collapseBehavior: 'widgetCollapseBehavior', collapsedStyle: 'widgetCollapsedStyle',
    capsuleArrangement: 'widgetCapsuleArrangementMode', keepVisibleOnShowDesktop: 'keepWidgetsVisibleOnShowDesktop',
    managedStorageRoot: 'defaultManagedStorageRootPath', autoOrganizeEnabled: 'desktopAutoOrganizationEnabled',
    autoOrganizeDelaySec: 'desktopAutoOrganizationDelaySeconds',
  };
  const settings = {};
  for (const [key, field] of Object.entries(names)) settings[key] = scalar(s[field]);
  for (const key of ['theme', 'searchHotkeyEnabled', 'searchDisplayMode', 'searchEverythingEnabled',
    'clipboardRecordingEnabled', 'clipboardHotkeyEnabled', 'clipboardSensitiveProtectionMode',
    'quickCaptureEnabled', 'todoEnabled', 'musicShowLyrics', 'weatherDataSource', 'lastRunVersion']) {
    settings[key] = scalar(s[key]);
  }
  settings.rulesCount = Array.isArray(s.desktopOrganizationRules) ? s.desktopOrganizationRules.length : 0;
  return settings;
}

function displayWidget(w, permissions) {
  const overrides = permissions?.[w.id]?.overrides;
  return {
    id: scalar(w.id), name: scalar(w.name), kind: scalar(w.widgetKind),
    visible: scalar(w.isVisible), collapsed: scalar(w.isCollapsed), disabled: scalar(w.isDisabled),
    mappedFolderPath: scalar(w.mappedFolderPath), managedFolderName: scalar(w.managedFolderName),
    width: scalar(w.width), height: scalar(w.height), anchor: scalar(w.positionAnchor),
    monitor: scalar(w.boundScreenLabel || w.positionMonitorDeviceName),
    permissions: object(overrides) ? flags(overrides) : null,
  };
}

// Read only manifest.json from the ZIP central directory. No package files
// are extracted or executed, and compressed data has a hard output limit.
async function archiveManifest(file) {
  if ((await info(file))?.size > (32 << 20)) return;
  const zip = await readFile(file);
  const end = zip.lastIndexOf(Buffer.from([80, 75, 5, 6]));
  if (end < 0 || end + 22 > zip.length) return;
  let offset = zip.readUInt32LE(end + 16);
  while (offset + 46 <= end && zip.readUInt32LE(offset) === 0x02014b50) {
    const size = zip.readUInt32LE(offset + 20), length = zip.readUInt16LE(offset + 28);
    const name = zip.toString('utf8', offset + 46, offset + 46 + length);
    if (/(^|[\\/])manifest\.json$/i.test(name)) {
      const local = zip.readUInt32LE(offset + 42), method = zip.readUInt16LE(offset + 10);
      if (zip.readUInt32LE(local) !== 0x04034b50 || ![0, 8].includes(method) || size > (2 << 20)) return;
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);
      return parseJson((method ? inflateRawSync(data, { maxOutputLength: 2 << 20 }) : data).toString('utf8'));
    }
    offset += 46 + length + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
  }
}

async function packages(dir, widgets) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const result = new Map();
  for (const entry of entries) {
    const file = join(dir, entry.name);
    const archive = entry.isFile() && /\.dbxwidget$/i.test(entry.name);
    if (!archive && !entry.isDirectory()) continue;
    const data = await (archive ? archiveManifest(file) : jsonFile(join(file, 'manifest.json'))).catch(() => null);
    if (!data || typeof data.id !== 'string' || !data.id || typeof data.name !== 'string') continue;
    const { id, name } = data, version = String(scalar(data.version) ?? '');
    const installedOnDesktop = widgets.some(w => w.id === id || w.name === name) || !!result.get(id)?.installedOnDesktop;
    if (result.get(id)?.version.localeCompare(version, 'en', { numeric: true }) >= 0) {
      result.get(id).installedOnDesktop = installedOnDesktop;
      continue;
    }
    result.set(id, { id, name, version, packageName: archive ? entry.name : entry.name + '.dbxwidget',
      description: scalar(data.description) ?? '', installedOnDesktop });
  }
  return [...result.values()];
}

function absolute(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || /^[\\/]{2}/.test(path) ||
      path.includes('\0') || path.split(/[\\/]/).includes('..') ||
      (windows && (!/^[a-z]:[\\/]/i.test(path) || path.slice(2).includes(':')))) reject('需要安全的本机绝对路径');
  return resolve(path);
}
function contains(base, path) {
  const rel = relative(base, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}
async function hasSymlinkComponent(target) {
  let cur = target;
  while (true) {
    const st = await info(cur);
    if (st?.isSymbolicLink()) return true;
    const parent = dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
}
async function directory(input) {
  const path = absolute(input);
  const st = await info(path);
  if (!st?.isDirectory() || await hasSymlinkComponent(path)) reject('目标必须是真实目录，不能使用链接');
  const real = await realpath(path);
  const drive = parse(real).root;
  const protectedDirs = windows
    ? [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData,
      ...['Windows', 'Program Files', 'Program Files (x86)', 'ProgramData', 'System Volume Information', '$Recycle.Bin']
        .map(name => join(drive, name))]
    : ['/etc', '/bin', '/boot', '/usr', '/dev', '/proc', '/sys', '/sbin', '/lib', '/System'];
  if (real === drive || protectedDirs.some(dir => dir && (contains(dir, real) || contains(dir, path)))) {
    reject('禁止整理系统目录', 403);
  }
  return real;
}
async function checkFolder(path) {
  const stat = await info(path);
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink() || relative(path, await realpath(path)))) reject('分类目录不安全', 403);
  return !!stat;
}
function eligible(name, includeShortcuts) {
  return name && !/^[.]|^~\$|^(desktop\.ini|thumbs\.db|ehthumbs\.db)$|\.(crdownload|part|tmp)$|[. ]$|[<>:"/\\|?*\x00-\x1f]/i.test(name)
    && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9]) *(\.|$)/i.test(name) && (includeShortcuts || !/\.lnk$/i.test(name));
}
async function shellText(script, input = '') {
  const result = await runPowerShell(script, { input, maxBytes: 4 << 20, timeoutMs: 30000 });
  if (result.exitCode !== 0 || result.timedOut || result.truncated) reject('无法读取 Windows 文件属性', 503);
  return result.stdout.trim();
}
async function hiddenFiles(path) {
  if (!windows) return new Set();
  const text = await shellText(`
    $dir = [IO.DirectoryInfo]::new([Console]::In.ReadToEnd())
    $names = @($dir.EnumerateFiles() | Where-Object { $_.Attributes -band 1030 } | ForEach-Object { $_.Name })
    [Console]::Write((ConvertTo-Json -InputObject $names -Compress))`, path);
  return new Set(JSON.parse(text));
}

function validatePair(path, move, undo = false) {
  const from = absolute(move?.from), to = absolute(move?.to);
  const name = basename(from), folder = dirname(to);
  if (dirname(from) !== path || dirname(folder) !== path || !folders.has(basename(folder)) ||
      !eligible(name, true) || !eligible(basename(to), true) || (!undo && basename(to) !== name)) {
    reject('文件必须位于目标目录顶层，并移入合法分类目录');
  }
  return { from, to };
}

// File.Move on Windows uses a non-replacing native move. Pass only JSON on
// stdin, never interpolate paths in PowerShell. Recheck attributes at use.
async function moveFiles(pairs) {
  if (!pairs.length) return [];
  if (windows) {
    const result = await shellText(`
      $moves = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
      foreach ($move in $moves) {
        try {
          $source = [IO.FileInfo]::new($move.from)
          $parent = [IO.DirectoryInfo]::new([IO.Path]::GetDirectoryName($move.to))
          if (($source.Attributes -band 1046) -or (($source.Directory.Attributes -bor $parent.Attributes) -band 1024)) {
            [Console]::Write('0')
            continue
          }
          [IO.File]::Move($move.from, $move.to)
          [Console]::Write('1')
        } catch { [Console]::Write('0') }
      }`, JSON.stringify(pairs));
    if (result.length !== pairs.length || /[^01]/.test(result)) reject('移动结果不完整，请检查整理历史', 503);
    return Array.from(result, c => c === '1');
  }
  const success = [];
  for (const { from, to } of pairs) {
    try {
      if (!(await info(from))?.isFile() || !await checkFolder(dirname(to)) || !await checkFolder(dirname(from))) reject('路径已变更');
      // Node rename can overwrite an existing file. Publish exclusively instead.
      try { await link(from, to); }
      catch (e) {
        if (e.code !== 'EXDEV') throw e;
        await copyFile(from, to, constants.COPYFILE_EXCL);
      }
      await unlink(from);
      success.push(true);
    } catch { success.push(false); }
  }
  return success;
}

async function uniquePath(path, reserved) {
  const { dir, name, ext } = parse(path);
  let candidate = path, i = 0;
  while (reserved.has(candidate.toLowerCase()) || await info(candidate)) {
    candidate = join(dir, name + ' (' + (++i) + ')' + ext);
  }
  reserved.add(candidate.toLowerCase());
  return candidate;
}

async function windowsDesktopIcons(desired) {
  if (!windows) return { supported: false, visible: null };
  const mode = desired === undefined ? 'get' : desired ? 'show' : 'hide';
  const text = await shellText(`
    $mode = [Console]::In.ReadToEnd().Trim()
    $cs = @"
using System;
using System.Runtime.InteropServices;
public static class UndefDesktopIcons {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr childAfter, string cls, string win);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  public static string Run(string op) {
    IntPtr defView = IntPtr.Zero;
    IntPtr progman = FindWindowEx(IntPtr.Zero, IntPtr.Zero, "Progman", null);
    if (progman != IntPtr.Zero) defView = FindWindowEx(progman, IntPtr.Zero, "SHELLDLL_DefView", null);
    if (defView == IntPtr.Zero) {
      EnumWindows((h, lp) => {
        IntPtr dv = FindWindowEx(h, IntPtr.Zero, "SHELLDLL_DefView", null);
        if (dv != IntPtr.Zero) { defView = dv; return false; }
        return true;
      }, IntPtr.Zero);
    }
    if (defView == IntPtr.Zero) return "unavailable";
    IntPtr listView = FindWindowEx(defView, IntPtr.Zero, "SysListView32", "FolderView");
    if (listView == IntPtr.Zero) listView = FindWindowEx(defView, IntPtr.Zero, "SysListView32", null);
    if (listView == IntPtr.Zero) return "unavailable";
    bool cur = IsWindowVisible(listView);
    if ((op == "show" && !cur) || (op == "hide" && cur)) {
      SendMessage(defView, 0x0111, (IntPtr)0x7402, IntPtr.Zero);
      cur = IsWindowVisible(listView);
    }
    return cur ? "1" : "0";
  }
}
"@
    if (-not ('UndefDesktopIcons' -as [type])) { Add-Type -TypeDefinition $cs }
    [Console]::Write([UndefDesktopIcons]::Run($mode))`, mode);
  if (text === 'unavailable') return { supported: false, visible: null };
  return { supported: true, visible: text === '1' };
}

export function createNativeDeskboxAdapter({
  dataDir = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'DeskBox', 'data'),
  historyDir = dataDir, desktopPath, desktopIconsController,
  packagedDir = [root, dirname(root), dirname(process.execPath)].map(dir => join(dir, 'engines', 'deskbox'))
    .find(existsSync) || join(root, 'integrations', 'deskbox'),
} = {}) {
  const historyPath = join(historyDir, 'deskbox-organize-history.json');
  const settingsPath = join(dataDir, 'settings.json');
  const iconsDriver = desktopIconsController || windowsDesktopIcons;
  async function desktop() {
    if (!desktopPath && windows) desktopPath = await shellText("[Environment]::GetFolderPath('DesktopDirectory')").catch(() => '');
    return desktopPath ||= join(homedir(), 'Desktop');
  }
  async function history() {
    const rows = await jsonFile(historyPath) ?? [];
    if (!Array.isArray(rows) || !rows.every(row => object(row) && Array.isArray(row.moved))) reject('整理历史损坏，已停止操作');
    return rows;
  }
  async function getState() {
    const [settings, layoutDoc, permissions] = await Promise.all(
      ['settings.json', 'widget-layout.json', 'widget-permissions.json'].map(name => jsonFile(join(dataDir, name)).catch(() => null)));
    const layout = layoutDoc?.layout || {};
    const widgets = (Array.isArray(layout.widgets) ? layout.widgets : []).filter(object)
      .map(w => displayWidget(w, permissions?.widgets ?? permissions?.permissionsById ?? permissions));
    const organizeHistory = (await history().catch(() => [])).slice(0, 10).map(row => ({
      opId: scalar(row.opId), createdAt: scalar(row.createdAt), targetPath: scalar(row.targetPath),
      movedCount: row.moved.length, undone: !!row.undone, undoneAt: scalar(row.undoneAt),
    }));
    return { installed: !!(settings || layoutDoc || permissions), settings: displaySettings(settings || {}),
      widgets, featureStates: flags(layout.featureWidgetEnabledStates), packagedWidgets: await packages(packagedDir, widgets),
      organizeHistory, desktopPath: await desktop() };
  }

  async function planOrganize({ targetPath, mode = 'smart', includeShortcuts = false } = {}) {
    if (mode !== 'smart' || typeof includeShortcuts !== 'boolean') reject('整理参数无效');
    const path = await directory(targetPath === undefined ? await desktop() : targetPath);
    const hidden = await hiddenFiles(path);
    const entries = await readdir(path, { withFileTypes: true });
    const groups = new Map();
    let totalFiles = 0;
    for (const entry of entries) {
      const { name } = entry, from = join(path, name);
      if (!entry.isFile() || !eligible(name, includeShortcuts) || hidden.has(name) || from === historyPath) continue;
      const stat = await info(from);
      if (!stat?.isFile()) continue;
      const category = categoryOf(name), targetDir = join(path, category);
      if (!groups.has(category)) {
        await checkFolder(targetDir);
        groups.set(category, { category, targetDir, files: [] });
      }
      groups.get(category).files.push({ name, from, to: join(targetDir, name), size: stat.size });
      totalFiles++;
    }
    return { planId: randomUUID(), targetPath: path, totalFiles, groups: [...groups.values()], skippedCount: entries.length - totalFiles };
  }

  async function applyOrganize({ targetPath, moves } = {}) {
    if (!Array.isArray(moves) || !moves.length) reject('请选择要移动的文件');
    const path = await directory(targetPath);
    const pairs = moves.map(move => validatePair(path, move));
    const hidden = await hiddenFiles(path);
    const sources = new Set(), dirs = new Set(), reserved = new Set(), identities = {};
    // Preflight the whole batch before creating any folder.
    for (const pair of pairs) {
      const key = windows ? pair.from.toLowerCase() : pair.from;
      const fileId = await identity(pair.from);
      if (!fileId || sources.has(key) || hidden.has(basename(pair.from)) || !relative(historyPath, pair.from)) {
        reject('来源必须是不重复的普通文件');
      }
      identities[pair.from] = fileId;
      sources.add(key);
      const dir = dirname(pair.to);
      if (!dirs.has(dir)) await checkFolder(dir);
      dirs.add(dir);
      pair.to = await uniquePath(pair.to, reserved);
    }
    const rows = await history();
    const row = { opId: randomUUID(), createdAt: new Date().toISOString(), targetPath: path, moved: [], createdDirs: [], identities };
    await mkdir(historyDir, { recursive: true });
    for (const dir of dirs) {
      if (!await checkFolder(dir)) {
        await mkdir(dir);
        row.createdDirs.push(dir);
      }
    }
    // Persist the intent first, so a process interruption cannot orphan moved files.
    rows.unshift(row);
    row.pending = pairs;
    writeJson(historyPath, rows);
    const results = await moveFiles(pairs);
    row.moved = pairs.filter((_, i) => results[i]);
    // A cross-device copy has a new file identity. Never undo a replacement
    // that somebody subsequently saved at the same destination path.
    const devices = new Map();
    for (const { from, to } of row.moved) {
      const dir = dirname(to);
      if (!devices.has(dir)) devices.set(dir, (await info(dir, { bigint: true }))?.dev);
      if (devices.get(dir) !== BigInt(identities[from].split(':')[0])) identities[from] = await identity(to);
    }
    delete row.pending;
    const conflicts = pairs.filter((_, i) => !results[i]);
    if (!row.moved.length) {
      rows.shift();
      for (const dir of row.createdDirs) await rmdir(dir).catch(() => {});
    }
    writeJson(historyPath, rows);
    return { opId: row.opId, createdAt: row.createdAt, targetPath: path, moved: row.moved, movedCount: row.moved.length, conflicts };
  }

  async function undoOrganize({ opId } = {}) {
    const rows = await history();
    const row = rows.find(item => opId === undefined ? !item.undone : item.opId === opId);
    if (!row) reject('未找到可撤销的整理记录', 404);
    if (row.undone) reject('该记录已撤销', 409);
    const path = await directory(row.targetPath);
    const done = new Set(row.restored || []), conflicts = [], candidates = [];
    const dirs = new Set();
    for (const move of row.pending ?? row.moved) {
      const { from, to } = validatePair(path, move, true);
      const dir = dirname(to);
      await checkFolder(dir);
      dirs.add(dir);
      if (done.has(from)) continue;
      if (row.pending) {
        if (await info(from) || !(await info(to))?.isFile()) continue;
        row.moved.push({ from, to });
      }
      const current = await identity(to);
      if (await info(from)) conflicts.push({ from, to, reason: '原位置已占用' });
      else if (!current || (row.identities && row.identities[from] !== current)) {
        conflicts.push({ from, to, reason: '文件已被替换或移除' });
      } else candidates.push({ from: to, to: from });
    }
    delete row.pending;
    const results = await moveFiles(candidates);
    const restored = candidates.filter((_, i) => results[i]);
    conflicts.push(...candidates.filter((_, i) => !results[i]));
    row.restored = [...done, ...restored.map(move => move.to)];
    row.undone = !conflicts.length;
    if (row.undone) row.undoneAt = new Date().toISOString();
    writeJson(historyPath, rows);
    for (const dir of dirs) {
      if (row.createdDirs?.includes(dir) && await checkFolder(dir)) await rmdir(dir).catch(() => {});
    }
    return { opId: row.opId, restored, restoredCount: restored.length, conflicts, undone: row.undone };
  }

  async function applyStylePreset({ preset = 'translucent-glass', opacity } = {}) {
    if (typeof preset !== 'string' || !Object.hasOwn(STYLE_PRESETS, preset)) reject('未知的 DeskBox 风格预设');
    if (opacity !== undefined && (typeof opacity !== 'number' || !Number.isFinite(opacity) || opacity < 0.05 || opacity > 1)) {
      reject('透明度必须在 0.05 到 1 之间');
    }
    const current = (await jsonFile(settingsPath)) ?? {};
    if (!object(current)) reject('无法安全读取 DeskBox 设置');
    const next = { ...current, ...STYLE_PRESETS[preset] };
    if (opacity !== undefined) next.widgetOpacity = Math.round(opacity * 100) / 100;
    await mkdir(dataDir, { recursive: true });
    writeJson(settingsPath, next);
    return { preset, settings: displaySettings(next), restartRecommended: true };
  }

  async function getDesktopIconsState() {
    return iconsDriver(undefined);
  }

  async function setDesktopIconsVisible({ visible } = {}) {
    if (typeof visible !== 'boolean') reject('visible 必须是布尔值');
    return iconsDriver(visible);
  }

  let queue = Promise.resolve();
  function serialize(action) {
    return args => {
      const result = queue.then(() => action(args));
      queue = result.catch(() => {});
      return result;
    };
  }
  return {
    getState,
    planOrganize,
    applyOrganize: serialize(applyOrganize),
    undoOrganize: serialize(undoOrganize),
    applyStylePreset: serialize(applyStylePreset),
    getDesktopIconsState,
    setDesktopIconsVisible: serialize(setDesktopIconsVisible),
  };
}
