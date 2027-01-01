import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { root } from '../config.mjs';

const defaults = {
  dock_position: 'top_center', monitor_policy: 'primary', scale_percent: 100, theme: 'auto',
  auto_hide_dock: false, auto_hide_delay_seconds: 3, expand_on_hover: false,
  keep_visible_during_activity: true, fullscreen_hide: true, maximized_hide: false,
  screenshot_hide: false, reduced_motion: 'system',
  alert_sound: { enabled: true, volume: 80, default: 'chime' }, plugins: {},
};
const pluginId = id => /^[a-z0-9-]+$/.test(id) && id !== 'host';
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
function invalid(message = 'Island 配置字段或值无效') {
  throw Object.assign(new Error(message), { statusCode: 400 });
}
function valid(key, v, writing = false) {
  if (typeof v === 'string' && /[\p{Cc}\p{Zl}\p{Zp}]/u.test(v)) return false;
  switch (key) {
    case 'dock_position':
      return typeof v === 'string' && (/^(?:(?:top|bottom)_(?:left|center|right)|(?:left|right)_center|taskbar_(?:left|right))$/.test(v) ||
        (/^(?:free:\d+|top|bottom|left|right):\d+$/.test(v) && v.split(':').slice(1).every(n => Number(n) <= 10000)));
    case 'monitor_policy': return typeof v === 'string' && /^(primary|cursor|foreground|monitor:[0-9a-fA-F]{8})$/.test(v);
    case 'theme': return typeof v === 'string' && (['auto', 'builtin'].includes(v) || (v.startsWith('plugin:') && pluginId(v.slice(7))));
    case 'reduced_motion': return ['system', 'always', 'never'].includes(v);
    // The host rejects the entire file for a non-step scale or a delay above ten.
    case 'scale_percent': return Number.isInteger(v) && v >= 75 && v <= (writing ? 150 : 250) && v % 25 === 0;
    case 'auto_hide_delay_seconds': return Number.isInteger(v) && v >= 0 && v <= 10;
    case 'volume': return Number.isInteger(v) && v >= 0 && v <= 100;
    case 'default': return typeof v === 'string' && /^[\w-]+(?::[\w-]+)*$/.test(v);
    default: return typeof v === 'boolean';
  }
}

function changes(patch) {
  const result = new Map();
  function visit(value, schema, prefix) {
    if (!object(value)) invalid();
    for (let [key, v] of Object.entries(value)) {
      if (!Object.hasOwn(schema, key)) invalid();
      if (key === 'plugins') {
        if (!object(v)) invalid();
        for (const [id, settings] of Object.entries(v)) {
          if (!pluginId(id)) invalid();
          visit(settings, { enabled: true }, 'plugins.' + id + '.');
        }
      } else if (object(schema[key])) visit(v, schema[key], key + '.');
      else {
        if (!valid(key, v, true)) invalid('Island 配置值无效（' + key + '）');
        if (key === 'reduced_motion' && v !== 'system') v = v === 'always' ? 'reduced' : 'full';
        result.set(prefix + key, JSON.stringify(v));
      }
    }
  }
  visit(patch, defaults, '');
  return result;
}

// Locate scalar spans, never serialize unrelated TOML. Skip comments, arrays and
// multiline strings as units so embedded lines cannot masquerade as settings.
function scan(source) {
  const values = new Map(), tables = new Map([['', { at: 0 }]]);
  const broken = () => invalid('无法安全解析 Island TOML，已保留原文件');
  let pos = 0, section = '';
  function space(lines = false) {
    while (pos < source.length) {
      if (/[ \t\r]/.test(source[pos]) || (lines && source[pos] === '\n')) pos++;
      else if (source[pos] === '#') {
        const end = source.indexOf('\n', pos);
        pos = end < 0 ? source.length : end;
      } else break;
    }
  }
  function quoted() {
    const start = pos, q = source[pos], delimiter = source.startsWith(q.repeat(3), pos) ? q.repeat(3) : q;
    pos += delimiter.length;
    while (pos < source.length) {
      if (source.startsWith(delimiter, pos)) {
        pos += delimiter.length;
        if (delimiter.length === 3) while (source[pos] === q) pos++;
        return source.slice(start, pos);
      }
      if (delimiter.length === 1 && source[pos] === '\n') broken();
      if (q === '"' && source[pos] === '\\') pos++;
      pos++;
    }
    broken();
  }
  function keyPath() {
    const keys = [];
    for (;;) {
      space();
      if (source[pos] === '"' || source[pos] === "'") {
        const raw = quoted();
        let key;
        try { key = raw[0] === '"' ? JSON.parse(raw) : raw.slice(1, -1); } catch { broken(); }
        keys.push(key.replaceAll('.', '\0'));
      } else {
        const start = pos;
        while (pos < source.length && /[\w-]/.test(source[pos])) pos++;
        if (start === pos) broken();
        keys.push(source.slice(start, pos));
      }
      space();
      if (source[pos] !== '.') return keys.join('.');
      pos++;
    }
  }
  function assignment(parent, depth = 0) {
    if (depth > 32) broken();
    const path = (parent ? parent + '.' : '') + keyPath();
    if (source[pos++] !== '=') broken();
    space();
    const start = pos;
    if (source[pos] === '{') {
      pos++;
      space(true);
      tables.set(path, { at: pos, inline: true, empty: source[pos] === '}' });
      while (source[pos] !== '}') {
        assignment(path, depth + 1);
        space(true);
        if (source[pos] === '}') break;
        if (source[pos++] !== ',') broken();
        space(true);
      }
      pos++;
      return;
    }
    let nesting = 0;
    while (pos < source.length) {
      const c = source[pos];
      if (!nesting && ',}#\r\n'.includes(c)) break;
      if (c === '"' || c === "'") quoted();
      else if (c === '#') space(true);
      else {
        if (c === '[' || c === '{') nesting++;
        if (c === ']' || c === '}') nesting--;
        pos++;
      }
    }
    const raw = source.slice(start, pos).trimEnd();
    if (nesting || !raw) broken();
    let value;
    if (raw.startsWith("'")) value = raw.slice(1, -1);
    else if (/^[+-]?\d(?:_?\d)*$/.test(raw)) value = Number(raw.replaceAll('_', ''));
    else if (/^(?:true|false|")/.test(raw)) {
      try { value = JSON.parse(raw); } catch { /* opaque TOML string */ }
    }
    values.set(path, { start, end: start + raw.length, value });
  }
  while (pos < source.length) {
    space(true);
    if (pos >= source.length) break;
    if (source[pos] === '[') {
      const array = source[++pos] === '[';
      if (array) pos++;
      section = keyPath();
      if (source[pos++] !== ']' || (array && source[pos++] !== ']')) broken();
      space();
      tables.set(section, { at: Math.min(pos + 1, source.length) });
    } else assignment(section);
    space();
    if (pos < source.length && source[pos++] !== '\n') broken();
  }
  return { values, tables };
}

function edit(source, updates) {
  const { values, tables } = scan(source);
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const edits = [], additions = new Map();
  for (const [path, text] of updates) {
    if (values.has(path)) {
      edits.push({ ...values.get(path), text });
      continue;
    }
    const parts = path.split('.');
    let key = parts.pop();
    while (parts.length && !tables.has(parts.join('.'))) {
      if (values.has(parts.join('.'))) invalid();
      key = parts.pop() + '.' + key;
    }
    const table = tables.get(parts.join('.'));
    if (!additions.has(table)) additions.set(table, []);
    additions.get(table).push(key + ' = ' + text);
  }
  for (const [{ at, inline, empty }, lines] of additions) {
    const text = inline ? lines.join(', ') + (empty ? '' : ', ') :
      (at && source[at - 1] !== '\n' ? newline : '') + lines.join(newline) + newline;
    edits.push({ start: at, end: at, text });
  }
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
    source = source.slice(0, start) + text + source.slice(end);
  }
  return source;
}

function readConfig(source) {
  const config = structuredClone(defaults);
  const { values, tables } = scan(source);
  for (const path of [...tables.keys(), ...values.keys()]) {
    const [, id] = /^plugins\.([a-z0-9-]+)(?:\.|$)/.exec(path) || [];
    if (id && pluginId(id)) config.plugins[id] = { enabled: values.get('plugins.' + id + '.enabled')?.value !== false };
  }
  for (const [prefix, fields] of [['', config], ['alert_sound.', config.alert_sound]]) {
    for (const key of Object.keys(fields)) {
      if (object(fields[key])) continue;
      let value = values.get(prefix + key)?.value;
      if (key === 'reduced_motion') value = value === 'reduced' ? 'always' : value === 'full' ? 'never' : value;
      if (valid(key, value)) fields[key] = value;
    }
  }
  return config;
}

async function optionalText(path) {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(path)); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

// Display metadata only. Trust decisions and signature verification stay with Island.
function metadata(token) {
  if (typeof token !== 'string' || token.length > 256 * 1024 ||
      !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return {};
  try {
    const encoded = token.split('.')[1], bytes = Buffer.from(encoded, 'base64url');
    if (bytes.toString('base64url') !== encoded) return {};
    const data = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes));
    return object(data) ? data : {};
  } catch { return {}; }
}
const string = v => typeof v === 'string' ? v : '';
function installed(source, plugins) {
  const { values, tables } = scan(source);
  const result = [];
  for (const path of tables.keys()) {
    const id = /^records\.([a-z0-9-]+)\.current$/.exec(path)?.[1];
    if (!id || !pluginId(id)) continue;
    const get = key => values.get(path + '.' + key)?.value;
    if (get('id') && get('id') !== id) continue;
    const info = metadata(get('manifest'));
    result.push({ id, version: string(get('version')), name: string(info.name) || id,
      description: string(info.description), author: string(info.author), min_host: string(info.min_host),
      tags: Array.isArray(info.tags) ? info.tags.filter(t => typeof t === 'string') : [],
      enabled: plugins[id]?.enabled ?? true });
  }
  return result;
}

async function bundled(dir, plugins) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const result = new Map();
  for (const file of entries) {
    if (!file.isFile() || !/\.lua$/i.test(file.name)) continue;
    const lua = await optionalText(join(dir, file.name)).catch(() => null);
    const header = /==IslandPlugin==([\s\S]*?)==\/IslandPlugin==/.exec(lua?.slice(0, 32768))?.[1];
    if (!header) continue;
    const fields = Object.fromEntries([...header.matchAll(/^[ \t]*(?:--[ \t]*)?@(\w+)[ \t]+(.+)$/gm)]
      .map(([, k, v]) => [k, v.trim()]));
    const { id, name, version = '', description = '', tags = '' } = fields;
    if (!id || !pluginId(id) || result.get(id)?.version.localeCompare(version, 'en', { numeric: true }) >= 0) continue;
    result.set(id, { id, name: name || id, version, description, tags: tags.split(/[\s,]+/).filter(Boolean),
      bundled: true, enabled: plugins[id]?.enabled ?? true });
  }
  return [...result.values()];
}

const run = promisify(execFile);
const tool = name => join(process.env.SystemRoot, 'System32', name + '.exe');
async function systemProxy(signal) {
  const env = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
  if (env || process.platform !== 'win32') return env;
  const { stdout = '' } = await run(tool('reg'), ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
    { signal, windowsHide: true, timeout: 2500 }).catch(() => ({}));
  if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(stdout)) return '';
  const server = stdout.match(/ProxyServer\s+REG_SZ\s+(.+)/i)?.[1].trim() || '';
  return server.match(/(?:^|;)\s*https\s*=\s*([^;]+)/i)?.[1] ||
    server.match(/(?:^|;)\s*http\s*=\s*([^;]+)/i)?.[1] || (server.includes('=') ? '' : server);
}

async function catalog(fetchImpl, signal) {
  const base = 'https://island.nodelane.net/v3/';
  const proxy = !fetchImpl && await systemProxy(signal);
  async function request(path) {
    signal.throwIfAborted();
    if (proxy) {
      const { stdout } = await run(process.platform === 'win32' ? tool('curl') : 'curl',
        ['-q', '-fsS', '--proto', '=https', '-x', proxy, base + path],
        { signal, windowsHide: true, maxBuffer: 4 << 20 });
      return JSON.parse(stdout);
    }
    const response = await (fetchImpl || fetch)(base + path, { signal, redirect: 'error' });
    if (response.ok === false) throw new Error();
    return response.json ? response.json() : response;
  }
  const index = await request('index.json');
  const list = Array.isArray(index) ? index : index.items ?? index.plugins ?? index.data ?? index.packages;
  if (Array.isArray(list)) return list;
  if (!Array.isArray(index.resources)) throw new Error();
  // NuShelf's index advertises services. Never follow arbitrary resource URLs.
  const items = [];
  while (items.length < 10000) {
    const page = await request('search?q=&skip=' + items.length + '&take=100&sort=downloads');
    if (!Array.isArray(page.data) || page.data.length > 100) throw new Error();
    items.push(...page.data);
    if (!page.data.length || items.length >= (page.totalHits ?? items.length)) break;
  }
  return items;
}

export function createNativeIslandAdapter({
  configPath = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Island', 'config.toml'),
  packagesIndexPath = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Island', 'packages', 'index.toml'),
  bundledDir = [root, dirname(root), dirname(process.execPath)].map(dir => join(dir, 'engines', 'island', 'bundled-plugins'))
    .find(existsSync) || join(root, 'integrations', 'nodelane-island'),
  fetchImpl,
} = {}) {
  async function getState() {
    const [source, index] = await Promise.all([optionalText(configPath), optionalText(packagesIndexPath)]);
    const config = readConfig((source || '').replace(/^\uFEFF/, ''));
    const installedPlugins = installed((index || '').replace(/^\uFEFF/, ''), config.plugins);
    const bundledPlugins = await bundled(bundledDir, config.plugins);
    return { config, installedPlugins, bundledPlugins, paths: { configPath, packagesIndexPath, bundledDir },
      available: source !== null || index !== null || bundledPlugins.length > 0 };
  }

  let writing = Promise.resolve();
  async function updateConfig(patch) {
    const updates = changes(patch);
    const result = writing.then(async () => {
      const source = await optionalText(configPath) ?? '';
      const bom = source.startsWith('\uFEFF') ? '\uFEFF' : '';
      const next = bom + edit(source.slice(bom.length), updates);
      if (next !== source) {
        await mkdir(dirname(configPath), { recursive: true });
        const tmp = configPath + '.' + randomUUID() + '.tmp';
        try {
          await writeFile(tmp, next, { flag: 'wx', mode: 0o600, flush: true });
          if ((await optionalText(configPath) ?? '') !== source) invalid('配置已变更，请刷新后重试');
          await rename(tmp, configPath);
        } finally { await unlink(tmp).catch(() => {}); }
      }
      return getState();
    });
    writing = result.catch(() => {});
    return result;
  }

  let cache, pending;
  async function getStoreCatalog({ force = false } = {}) {
    if (!force && cache && Date.now() - Date.parse(cache.fetchedAt) < 900000) return cache;
    if (pending) return pending;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    pending = Promise.race([catalog(fetchImpl, controller.signal), new Promise((_, reject) =>
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true }))])
      .then(items => cache = { items, fetchedAt: new Date().toISOString(), error: null })
      .catch(() => ({ items: [], fetchedAt: null, error: '暂时无法获取 Island 商店目录，请检查网络或代理。' }))
      .finally(() => { clearTimeout(timeout); pending = null; });
    return pending;
  }
  return { getState, updateConfig, getStoreCatalog };
}
