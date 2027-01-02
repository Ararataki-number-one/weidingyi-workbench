import { mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, isAbsolute, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { validateSidecarUrl } from './adapters/remote.mjs';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const defaultDataDir = process.env.SYMHUB_DATA_DIR || join(root, 'data');

export function writeJson(file, value) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600, flush: true });
    renameSync(tmp, file);
  } catch (error) {
    try { unlinkSync(tmp); } catch {}
    throw error;
  }
}

function defaults() {
  const home = homedir();
  const deskboxBoxes = [
    ['desktop', 'Desktop', join(home, 'Desktop'), 'monitor', '#0071E3'],
    ['scratch', 'Scratch', join(home, '.gemini', 'antigravity', 'scratch'), 'folder', '#188444'],
    ['documents', 'Documents', join(home, 'Documents'), 'file', '#9A5B13'],
  ].filter(([, , path]) => statSync(path, { throwIfNoEntry: false })?.isDirectory())
    .map(([id, name, path, icon, color]) => ({ id, name, path, icon, color, pinned: true }));
  const mcInstalled = Boolean(process.env.LOCALAPPDATA &&
    statSync(join(process.env.LOCALAPPDATA, 'SymHub', 'sidecars', 'meshcentral', 'node_modules', 'meshcentral', 'meshcentral.js'),
      { throwIfNoEntry: false })?.isFile());
  return {
    port: 4318, host: '0.0.0.0', workspaceRoot: process.cwd(), deskboxBoxes,
    autoStartTunnel: true, autoStartMeshCentral: true, codexApprovalMode: 'auto',
    sidecars: {
      meshCentralUrl: mcInstalled ? 'http://127.0.0.1:4430' : '',
      quickDeskUrl: '', glancesUrl: '', farfieldUrl: '', portaUrl: '', ttydUrl: '',
    },
    antigravity: { lsAddress: '', csrfToken: '' },
    musicBrain: {
      enabled: true,
      provider: 'auto',
      agyModel: 'gemini-helium-low',
      geminiApiKey: '',
      geminiBaseUrl: 'https://generativelanguage.googleapis.com',
      geminiModel: 'gemini-2.5-flash',
      openaiApiKey: '',
      openaiBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      openaiModel: 'qwen-omni-turbo',
      acrHost: '',
      acrAccessKey: '',
      acrAccessSecret: '',
      desktopOverlay: true,
    },
  };
}

function check(condition, message) {
  if (!condition) throw Object.assign(new Error(message), { statusCode: 400 });
}

function merge(base, patch) {
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  check(object(patch), 'Invalid configuration');
  const next = { ...base };
  for (const key of ['port', 'host', 'workspaceRoot', 'deskboxBoxes', 'autoStartTunnel', 'autoStartMeshCentral', 'codexApprovalMode']) {
    if (Object.hasOwn(patch, key)) next[key] = patch[key];
  }
  next.autoStartTunnel = next.autoStartTunnel !== false;
  next.autoStartMeshCentral = next.autoStartMeshCentral !== false;
  if (!['auto', 'safe'].includes(next.codexApprovalMode)) next.codexApprovalMode = 'auto';
  check(Number.isInteger(next.port) && next.port >= 0 && next.port <= 65535, 'Invalid port');
  check(typeof next.host === 'string' && /^[a-zA-Z0-9.:-]+$/.test(next.host), 'Invalid host');
  check(typeof next.workspaceRoot === 'string' && isAbsolute(next.workspaceRoot), 'Expected an absolute workspaceRoot');
  check(Array.isArray(next.deskboxBoxes), 'Invalid boxes');
  const seen = new Set();
  next.deskboxBoxes = next.deskboxBoxes.map(box => {
    check(object(box) && typeof box.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(box.id)
      && !seen.has(box.id) && typeof box.path === 'string' && isAbsolute(box.path)
      && typeof box.name === 'string' && box.name.trim(), 'Invalid or duplicate box');
    seen.add(box.id);
    const { id, name, path, icon = 'folder', color = '#0071E3', pinned = false } = box;
    return { id, name, path: resolve(path), icon: String(icon), color: String(color), pinned: !!pinned };
  });
  for (const group of ['sidecars', 'antigravity']) {
    if (!(group in patch)) continue;
    check(object(patch[group]), 'Invalid ' + group);
    next[group] = { ...base[group] };
    for (const key of Object.keys(base[group])) {
      if (!Object.hasOwn(patch[group], key)) continue;
      const value = patch[group][key];
      check(typeof value === 'string' && !/[\r\n\0]/.test(value), 'Invalid ' + key);
      if (value && group === 'sidecars') validateSidecarUrl(value);
      if (value && key === 'lsAddress') {
        check(/^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?\/?$/i.test(value),
          'Antigravity requires a local language server address');
      }
      next[group][key] = value;
    }
  }
  if ('musicBrain' in patch) {
    check(object(patch.musicBrain), 'Invalid musicBrain');
    next.musicBrain = { ...base.musicBrain };
    for (const key of ['enabled', 'desktopOverlay']) {
      if (Object.hasOwn(patch.musicBrain, key)) {
        check(typeof patch.musicBrain[key] === 'boolean', 'Invalid ' + key);
        next.musicBrain[key] = patch.musicBrain[key];
      }
    }
    if (Object.hasOwn(patch.musicBrain, 'provider')) {
      check(['auto', 'agy', 'gemini', 'openai'].includes(patch.musicBrain.provider), 'Invalid provider');
      next.musicBrain.provider = patch.musicBrain.provider;
    }
    if (Object.hasOwn(patch.musicBrain, 'agyModel')) {
      const value = patch.musicBrain.agyModel;
      check(typeof value === 'string' && (!value.trim() || /^[\w][\w.:-]{0,127}$/.test(value.trim())), 'Invalid agyModel');
      next.musicBrain.agyModel = value.trim() || 'gemini-helium-low';
    }
    for (const key of ['geminiApiKey', 'geminiBaseUrl', 'geminiModel', 'openaiApiKey', 'openaiBaseUrl', 'openaiModel', 'acrHost', 'acrAccessKey', 'acrAccessSecret']) {
      if (!Object.hasOwn(patch.musicBrain, key)) continue;
      const value = patch.musicBrain[key];
      check(typeof value === 'string' && !/[\r\n\0]/.test(value), 'Invalid ' + key);
      if (value && (key === 'geminiBaseUrl' || key === 'openaiBaseUrl')) {
        let u;
        try { u = new URL(value); } catch { check(false, 'Invalid ' + key); }
        check(u.protocol === 'https:' || u.protocol === 'http:', 'Invalid ' + key);
      }
      next.musicBrain[key] = value.trim();
    }
  }
  return next;
}

export function createConfig({ dataDir = defaultDataDir, config: overrides = {} } = {}) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = join(dataDir, 'config.json');
  let saved;
  try { saved = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const config = merge(merge(defaults(), saved ?? {}), overrides);
  if (saved === undefined) writeJson(file, config);

  function publicConfig() {
    const { lsAddress, csrfToken } = config.antigravity;
    const mb = config.musicBrain || {};
    return structuredClone({
      ...config,
      antigravity: {
        lsAddress: lsAddress || process.env.ANTIGRAVITY_LS_ADDRESS || '',
        hasCsrfToken: Boolean(csrfToken || process.env.ANTIGRAVITY_CSRF_TOKEN),
      },
      musicBrain: {
        enabled: mb.enabled !== false,
        provider: mb.provider || 'auto',
        agyModel: mb.agyModel || 'gemini-helium-low',
        geminiBaseUrl: mb.geminiBaseUrl || 'https://generativelanguage.googleapis.com',
        geminiModel: mb.geminiModel || 'gemini-2.5-flash',
        hasGeminiApiKey: Boolean(mb.geminiApiKey || process.env.UNDEF_GEMINI_API_KEY || process.env.GEMINI_API_KEY),
        openaiBaseUrl: mb.openaiBaseUrl || 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        openaiModel: mb.openaiModel || 'qwen-omni-turbo',
        hasOpenaiApiKey: Boolean(mb.openaiApiKey || process.env.UNDEF_AUDIO_API_KEY || process.env.DASHSCOPE_API_KEY),
        acrHost: mb.acrHost || process.env.ACR_HOST || '',
        acrAccessKey: mb.acrAccessKey || process.env.ACR_ACCESS_KEY || '',
        hasAcrSecret: Boolean(mb.acrAccessSecret || process.env.ACR_ACCESS_SECRET),
        desktopOverlay: mb.desktopOverlay !== false,
      },
    });
  }
  function saveConfig(patch) {
    const next = merge(config, patch);
    writeJson(file, next);
    Object.assign(config, next);
    return publicConfig();
  }
  return { config, publicConfig, saveConfig };
}
