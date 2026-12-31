import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, readdir, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { runPowerShell } from './remote.mjs';

function reject(message, status = 400) {
  throw Object.assign(new Error(message), { status, statusCode: status });
}

function inside(root, target) {
  const rel = path.relative(root, target);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

// Apply Windows filename rules even when running the adapter on another OS.
// This excludes NTFS alternate data streams, device names and UNC/drive prefixes.
function validName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 255
    && !/[<>:"/\\|?*\x00-\x1f]|[. ]$/u.test(name)
    && !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(name);
}

function segments(subpath) {
  if (subpath === '') return [];
  if (typeof subpath !== 'string' || /^[\\/]/.test(subpath)) reject('Invalid box subpath');
  const parts = subpath.split(/[\\/]/).filter(Boolean);
  if (!parts.every(validName)) reject('Unsafe box path or traversal', 403);
  return parts;
}

async function directory(folder) {
  if (typeof folder !== 'string' || !path.isAbsolute(folder) || /^[\\/]{2}/.test(folder)) {
    reject('An absolute local directory is required');
  }
  const root = await realpath(folder);
  if (/^[\\/]{2}/.test(root) || !(await stat(root)).isDirectory()) reject('Invalid local directory');
  return root;
}

function entry(name, info, parts) {
  return {
    name, isDir: info.isDirectory(), size: info.isDirectory() ? 0 : info.size,
    mtime: info.mtime.toISOString(), ext: info.isDirectory() ? '' : path.extname(name).toLowerCase(),
    relPath: [...parts, name].join('/'),
  };
}

async function clipboard(script, input) {
  const result = await runPowerShell(script, { input, maxBytes: 1024 * 1024 });
  if (result.exitCode !== 0 || result.truncated || result.timedOut) {
    reject(result.truncated ? 'Clipboard exceeds 1 MiB' : 'Windows clipboard is unavailable', 503);
  }
  return result.stdout;
}

export async function readWindowsClipboard() {
  return clipboard('[Console]::Write([string](Get-Clipboard -Raw -Format Text))');
}

export async function writeWindowsClipboard(text) {
  if (typeof text !== 'string' || text.includes('\0')) reject('Clipboard text is required');
  if (Buffer.byteLength(text) > 1024 * 1024) reject('Clipboard exceeds 1 MiB', 413);
  await clipboard('Set-Clipboard -Value ([Console]::In.ReadToEnd())', text);
  return { ok: true };
}

export function createDeskboxAdapter({ config, saveConfig }) {
  const listBoxes = () => config.deskboxBoxes ?? [];

  async function addBox({ path: folder, name, icon, color, pinned } = {}) {
    const root = await directory(folder);
    const boxes = listBoxes();
    if (boxes.some(box => path.relative(box.path, root) === '')) reject('Folder already mapped', 409);
    const box = {
      id: randomUUID(), path: root,
      name: (typeof name === 'string' && name.trim()) || path.basename(root) || root,
      icon: typeof icon === 'string' ? icon : 'folder',
      color: typeof color === 'string' ? color : '#0071E3',
      pinned: pinned === true,
    };
    saveConfig({ deskboxBoxes: [...boxes, box] });
    return box;
  }

  function removeBox(id) {
    const remaining = listBoxes().filter(box => box.id !== id);
    if (remaining.length === listBoxes().length) reject('Box not found', 404);
    saveConfig({ deskboxBoxes: remaining });
    return { ok: true };
  }

  async function resolveDirectory(boxId, subpath) {
    const box = listBoxes().find(item => item.id === boxId);
    if (!box) reject('Box not found', 404);
    const parts = segments(subpath);
    const root = await directory(box.path);
    const target = await realpath(path.join(root, ...parts));
    if (!inside(root, target)) reject('Path escapes the mapped folder', 403);
    if (!(await stat(target)).isDirectory()) reject('Not a directory');
    return { target, parts };
  }

  async function listFiles(boxId, subpath = '') {
    const { target, parts } = await resolveDirectory(boxId, subpath);
    const files = [];
    const entries = await readdir(target, { withFileTypes: true });
    // Limit outstanding stat operations when a mapped directory is large.
    for (let offset = 0; offset < entries.length; offset += 32) {
      await Promise.all(entries.slice(offset, offset + 32).map(async item => {
        if (!validName(item.name) || item.isSymbolicLink()) return;
        const info = await lstat(path.join(target, item.name)).catch(() => null);
        if (info?.isFile() || info?.isDirectory()) files.push(entry(item.name, info, parts));
      }));
    }
    return files.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
  }

  async function createFile(boxId, subpath = '', name, content = '', { overwrite = false } = {}) {
    if (!validName(name) || typeof content !== 'string') reject('Invalid filename or content');
    const { target, parts } = await resolveDirectory(boxId, subpath);
    const file = path.join(target, name);
    if (overwrite === true) {
      // Replace the directory entry, never truncate through a symlink or hard link.
      const existing = await lstat(file).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (existing && !existing.isFile()) reject('Only regular files can be replaced', 403);
      const staging = path.join(target, '.symhub-' + randomUUID() + '.tmp');
      await writeFile(staging, content, { flag: 'wx' });
      try {
        await rename(staging, file);
      } catch (error) {
        await unlink(staging).catch(() => {});
        throw error;
      }
    } else {
      try {
        await writeFile(file, content, { flag: 'wx' });
      } catch (error) {
        if (error.code === 'EEXIST') reject('File already exists', 409);
        throw error;
      }
    }
    return entry(name, await lstat(file), parts);
  }

  async function openInExplorer(targetPath) {
    if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath) || /^[\\/]{2}/.test(targetPath)) {
      reject('An absolute local path is required');
    }
    for (const box of listBoxes()) {
      if (!inside(box.path, targetPath)) continue;
      const relative = path.relative(box.path, targetPath);
      segments(relative);
      const root = await directory(box.path);
      const target = await realpath(path.join(root, relative));
      if (!inside(root, target)) reject('Path escapes the mapped folder', 403);
      if (process.platform !== 'win32') reject('Explorer requires Windows', 501);
      // Selecting a file avoids executing shell associations or shortcuts.
      const args = (await stat(target)).isDirectory() ? [target] : ['/select,', target];
      const exe = path.join(process.env.SystemRoot, 'explorer.exe');
      await new Promise((resolve, rejectSpawn) => {
        const child = spawn(exe, args, { shell: false, stdio: 'ignore', windowsHide: true });
        child.once('error', rejectSpawn);
        child.once('spawn', () => { child.unref(); resolve(); });
      });
      return { ok: true };
    }
    reject('Path must be inside a mapped folder', 403);
  }

  async function smokeTest() {
    const boxes = listBoxes();
    const checks = await Promise.allSettled(boxes.map(box => directory(box.path)));
    const count = checks.filter(item => item.status === 'fulfilled').length;
    const passed = count === boxes.length;
    return { passed, status: passed ? 'ok' : 'degraded', detail: count + '/' + boxes.length + ' folders accessible' };
  }

  return { listBoxes, addBox, removeBox, listFiles, createFile, openInExplorer,
    readWindowsClipboard, writeWindowsClipboard, smokeTest };
}
