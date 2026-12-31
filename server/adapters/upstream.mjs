import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { defaultDataDir, writeJson } from '../config.mjs';

const projects = JSON.parse(readFileSync(new URL('../../upstream-manifest.json', import.meta.url), 'utf8'));
const releaseTTL = 6 * 60 * 60 * 1000;
const contracts = {
  db_fts5: 'SQLite FTS5', codex_adapter: 'Codex', antigravity_adapter: 'Antigravity',
  system_adapter: 'System metrics', deskbox_adapter: 'DeskBox', remote_adapter: 'Remote control',
  auth_qr: 'Pairing QR',
};

// Never execute manifest commands or interpolate paths into PowerShell code.
function run(file, args, env = {}) {
  return new Promise(resolve => {
    execFile(file, args, {
      windowsHide: true, timeout: 3000, maxBuffer: 32 * 1024, env: { ...process.env, ...env },
    }, (err, stdout, stderr) => resolve(err ? '' : (stdout || stderr).trim()));
  });
}

function versionOf(text) {
  return text?.match(/\d+(?:\.\d+){1,3}(?:-[\w.-]+)?/)?.[0] || null;
}

function newer(latest, local) {
  const target = versionOf(latest);
  if (!target || !local) return false;
  const left = target.split('-')[0].split('.').map(Number);
  const right = local.split('-')[0].split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff) return diff > 0;
  }
  return !target.includes('-') && local.includes('-');
}

async function detectTools() {
  const win = process.platform === 'win32';
  const { LOCALAPPDATA, APPDATA, ProgramFiles, SystemRoot } = process.env;
  const sidecars = LOCALAPPDATA && join(LOCALAPPDATA, 'SymHub', 'sidecars');
  const paths = (process.env.PATH || '').split(delimiter).map(p => p.replace(/^"|"$/g, '')).filter(isAbsolute);
  const tools = { node: { installed: true, version: process.versions.node } };

  async function executable(id, name, dirs, args = ['--version']) {
    const file = name + (win ? '.exe' : '');
    for (const dir of [...dirs.filter(Boolean), ...paths]) {
      const path = join(dir, file);
      if (!(await stat(path).catch(() => null))?.isFile()) continue;
      // Read GUI file metadata without ever launching the app.
      let output = '';
      if (args) output = await run(path, args);
      else if (win) {
        output = await run(join(SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
          ['-NoProfile', '-NonInteractive', '-Command',
            '[Diagnostics.FileVersionInfo]::GetVersionInfo($env:SYMHUB_FILE).ProductVersion'],
          { SYMHUB_FILE: path });
      }
      tools[id] = { installed: true, version: versionOf(output) };
      return;
    }
    tools[id] = { installed: false, version: null };
  }

  await Promise.all([
    executable('codex', 'codex', [LOCALAPPDATA && join(LOCALAPPDATA, 'Programs/OpenAI/Codex/bin')]),
    executable('glances', 'glances', [sidecars && join(sidecars, 'glances/Scripts')]),
    executable('tailscale', 'tailscale', [ProgramFiles && join(ProgramFiles, 'Tailscale')], ['version']),
    executable('cloudflared', 'cloudflared', [process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'cloudflared')]),
    executable('dotnet', 'dotnet', [ProgramFiles && join(ProgramFiles, 'dotnet')]),
    ...[['deskbox', 'DeskBox', 'DeskBox'], ['nodelane-island', 'NodeLane Island', 'island'],
      ['quickdesk', 'QuickDesk', 'QuickDesk'], ['rustdesk', 'RustDesk', 'RustDesk'],
      ['sessionview', 'SessionView', 'SessionView']].map(([id, folder, exe]) =>
      executable(id, exe, [LOCALAPPDATA && join(LOCALAPPDATA, 'Programs', folder),
        LOCALAPPDATA && join(LOCALAPPDATA, folder), ProgramFiles && join(ProgramFiles, folder)], null)),
  ]);

  for (const [id, pkg] of [['codex', '@openai/codex'], ['meshcentral', 'meshcentral'],
    ['farfield', '@farfield/server'], ['porta', null]]) {
    if (tools[id]?.installed) continue;
    const roots = [sidecars && join(sidecars, id), APPDATA && join(APPDATA, 'npm'), ...paths];
    for (const dir of roots.filter(Boolean)) {
      const file = pkg ? join(dir, 'node_modules', pkg, 'package.json') : join(dir, 'package.json');
      try {
        const meta = JSON.parse(await readFile(file, 'utf8'));
        if (meta.name !== (pkg || id)) continue;
        tools[id] = { installed: true, version: versionOf(meta.version) };
        break;
      } catch { /* absent or unreadable package metadata */ }
    }
  }
  return tools;
}

export function createUpstreamAdapter({ remote, adapters, dataDir = defaultDataDir, fetchImpl = fetch }) {
  const file = join(dataDir, 'upstream-cache.json');
  let cache = {}, releasesPending, toolsPending, toolsExpire = 0, count = 0;
  try { cache = JSON.parse(readFileSync(file, 'utf8')) || {}; } catch { /* cold start */ }

  async function fetchReleases() {
    const entries = await Promise.all(projects.map(async ({ id, repo }) => {
      try {
        const response = await fetchImpl('https://api.github.com/repos/' + repo + '/releases/latest', {
          headers: { 'User-Agent': 'SymHub-Workbench', Accept: 'application/vnd.github+json' },
          signal: AbortSignal.timeout(4000),
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error('HTTP ' + response.status);
        }
        const { tag_name: latestTag } = await response.json();
        if (typeof latestTag !== 'string' || !latestTag) throw new Error('Missing release tag');
        return [id, { latestTag, checkedAt: new Date().toISOString(), error: null }];
      } catch (err) {
        const previous = cache.releases?.[id];
        return [id, { latestTag: previous?.latestTag ?? null, checkedAt: previous?.checkedAt ?? null,
          error: /^HTTP \d+$/.test(err.message) ? err.message : 'Release lookup unavailable' }];
      }
    }));
    cache = { fetchedAt: Date.now(), releases: Object.fromEntries(entries) };
    try { writeJson(file, cache); } catch { /* retain the in-memory cache on read-only storage */ }
  }

  async function getStatus({ refresh = false } = {}) {
    if (!releasesPending && (refresh || !cache.fetchedAt || Date.now() - cache.fetchedAt >= releaseTTL)) {
      releasesPending = fetchReleases().finally(() => { releasesPending = null; });
    }
    if (!toolsPending || refresh || Date.now() >= toolsExpire) {
      toolsExpire = Date.now() + 60_000;
      toolsPending = detectTools();
    }
    const [tools, sidecars] = await Promise.all([toolsPending, remote.getSidecarStatus(), releasesPending]);
    const items = projects.map(project => {
      const local = tools[project.id];
      const sidecar = sidecars.find(s => s.id === project.id) ?? null;
      const release = cache.releases?.[project.id];
      return { ...project, installed: local?.installed ?? false, installedVersion: local?.version ?? null,
        latestVersion: release?.latestTag ?? null, checkedAt: release?.checkedAt ?? null,
        releaseError: release?.error ?? null, sidecar, reachable: sidecar?.reachable ?? null,
        updateAvailable: newer(release?.latestTag, local?.version) };
    });
    count = items.filter(p => p.updateAvailable).length;
    return { projects: items, tools, sidecars, updateCount: count, fetchedAt: new Date(cache.fetchedAt).toISOString() };
  }

  async function runSmokeTests() {
    const ranAt = new Date().toISOString();
    const results = await Promise.all(Object.entries(contracts).map(async ([id, name]) => {
      const start = performance.now();
      let outcome;
      try { outcome = await adapters[id].smokeTest(); }
      catch { outcome = { passed: false, status: 'error', detail: 'Adapter check failed' }; }
      return { id, name, passed: outcome.passed === true, status: outcome.status, detail: outcome.detail,
        durationMs: Math.round(performance.now() - start) };
    }));
    return { ok: results.every(r => r.passed), ranAt, results };
  }

  return { getStatus, runSmokeTests, updateCount: () => count };
}
