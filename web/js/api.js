export const $ = (selector, root = document) => root.querySelector(selector),
  $$ = (selector, root = document) => [...root.querySelectorAll(selector)],
  enc = encodeURIComponent;
export const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
export const mode = document.body.dataset.mode,
  state = {
    view: 'overview',
    metrics: {},
    summary: {},
    samples: [],
    sessions: [],
    jobs: [],
    boxes: [],
    productivity: { todos: [], notes: [], clipboard: [] },
    config: {},
    health: {},
    desktop: {},
    ag: {},
  };
export const bus = new EventTarget(),
  emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail })),
  on = (name, fn) => bus.addEventListener(name, (e) => fn(e.detail));
export const themes = {
  obsidianDark: '碳黑工作台',
  defaultLight: '陶瓷浅色',
  warmStudio: '暖砂纸感',
  system: '跟随系统',
};
export const usage7d = () => api('ai/usage/7d');
export async function checkAppUpdate(force = false) {
  const update = await api('updater/check' + (force ? '?force=1' : ''));
  state.appUpdate = update;
  state.updateDownload = update.download;
  emit('updater_checked', update);
  return update;
}
export const getUpdaterStatus = () => api('updater/status');
export const downloadWindowsUpdate = () => post('updater/windows/download');
export function listenUpdater(stream) {
  stream.addEventListener('updater_progress', (event) => {
    emit('updater_progress', JSON.parse(event.data));
  });
}
const paths = {
  theme: 'M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20M12 2v20M12 5a7 7 0 0 1 0 14z',
  island: 'M7 6h10a6 6 0 1 1 0 12H7A6 6 0 1 1 7 6zM16 12h1',
  overview: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  ai: 'M3 6a3 3 0 013-3h12a3 3 0 013 3v9a3 3 0 01-3 3H9l-6 4zM8 9h8M8 13h5',
  desktop: 'm3 7 9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10M8 5l9 5',
  remote: 'M4 3h16q2 0 2 2v11H2V5q0-2 2-2M12 16v5M7 21h10M6 10h3l2-4 3 7 2-3h2',
  settings:
    'm10 2 4 0 .7 2.5 2 .9L19 4.3l2.5 4-2 2v3.4l2 2-2.5 4-2.3-1.1-2 .9L14 22h-4l-.7-2.5-2-.9L5 19.7l-2.5-4 2-2v-3.4l-2-2 2.5-4 2.3 1.1 2-.9zM16 12a4 4 0 11-8 0 4 4 0 018 0',
  search: 'M17 10a7 7 0 11-14 0 7 7 0 0114 0M15 15l6 6',
  right: 'M4 3h16q2 0 2 2v14q0 2-2 2H4q-2 0-2-2V5q0-2 2-2M15 3v18',
  plus: 'M12 4v16M4 12h16',
  x: 'M6 6l12 12M18 6 6 18',
  check: 'M4 12l5 5L20 6',
  down: 'm6 9 6 6 6-6',
  next: 'm9 6 6 6-6 6',
  back: 'm15 6-6 6 6 6',
  open: 'M14 3h7v7M21 3 10 14M10 4H5a2 2 0 00-2 2v13q0 2 2 2h12q2 0 2-2v-5',
  send: 'M12 19V5m0 0-6 6m6-6 6 6',
  stop: 'M6 6h12v12H6z',
  sidebar: 'M3 4h18v16H3zM9 4v16',
  slash: 'M16 4 8 20',
  cpu: 'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  ram: 'M2 6h20v11H2zM6 10v3m4-3v3m4-3v3m4-3v3M5 17v2m5-2v2m4-2v2m5-2v2',
  disk: 'M2 14l3-10h14l3 10v6H2zM2 14h20m-4 3h-1m-3 0h-1',
  net: 'M7 20V4L2 9m5-5 5 5m5-5v16l5-5m-5 5-5-5',
  pulse: 'M2 12h5l3-9 4 18 3-9h5',
  clip: 'M8 5H5q-1 0-1 2v13q0 2 2 2h12q2 0 2-2V7q0-2-2-2h-2M8 3h8v4H8zM8 12h8m-8 4h5',
  timer: 'M20 14a8 8 0 11-16 0 8 8 0 0116 0M9 2h6m-3 0v3m6 3 2-2m-8 8 3-4',
  merge: 'M4 9V6a3 3 0 013-3h10a3 3 0 013 3v3M12 21V8m-5 5 5-5 5 5',
  spark: 'M10 3Q10 12 2 13q8 1 8 9 1-8 9-9-8-1-9-10M19 2v6m-3-3h6',
  copy: 'M9 8h12v13H9zM5 16H3V3h12v2',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  folder: 'M2 6q0-2 2-2h5l3 3h8q2 0 2 2v10H2zM2 10h20',
  file: 'M5 2h9l5 5v15H5zM14 2v6h5M9 13h6m-6 4h4',
  todo: 'M21 12v6a3 3 0 01-3 3H6a3 3 0 01-3-3V6a3 3 0 013-3h10M8 11l4 4 10-11',
  pin: 'm9 3 12 12-3 1-3 4L4 9l4-3zM9 15l-6 6',
  star: 'm12 2 3 6.4 7 .9-5 5 1.3 7L12 18l-6.3 3.3L7 14.3l-5-5 7-.9z',
  refresh: 'M21 10a9 9 0 10-1 7m1-14v7h-7',
  phone: 'M7 2h10q2 0 2 2v16q0 2-2 2H7q-2 0-2-2V4q0-2 2-2M10 18h4',
  screen: 'M2 4h20v13H2zM12 17v4m-5 0h10',
  code: 'm8 6-6 6 6 6m8-12 6 6-6 6M14 3l-4 18',
  terminal: 'm4 6 6 6-6 6m9 0h7',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 018 0v3m-4 5v2',
  mute: 'M3 9h4l5-5v16l-5-5H3zM16 9l6 6m0-6-6 6',
  play: 'M4 4v16l10-8zM17 5v14m4-14v14',
  skip: 'M4 4v16l12-8zM20 4v16',
  codex:
    'M7 4.5A5 5 0 0116 4a5 5 0 015 7 5 5 0 01-4 8.5A5 5 0 018 20a5 5 0 01-5-7 5 5 0 014-8.5ZM7 4.5v10l9 5.2M16 4 7 9.3M21 11l-9-5M17 19.5v-10L8 4M8 20l9-5.2M3 13l9 5',
  antigravity: 'M2 19C7 19 8 5 12 5s5 14 10 14M7 15q5-6 10 0',
};
export function icon(name, size = 18) {
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name] || paths.spark}"/></svg>`;
}
export const btn = (action, glyph, title, attrs = '', label = '') =>
  `<button type="button" class="${label ? 'action' : 'icon'}" data-act="${action}" title="${esc(title)}" aria-label="${esc(title)}" ${attrs}>${icon(glyph)}${esc(label)}</button>`;
export const status = (text, tone = 'sub') => `<span class="status-pill ${tone}">${esc(text)}</span>`;
export const provider = (p) => (p === 'antigravity' ? 'Antigravity' : 'Codex'),
  badge = (p) =>
    `<span class="brand-icon ${p === 'antigravity' ? 'purple' : 'blue'}" title="${provider(p)}">${icon(p, 21)}</span>`;
export const number = (n) =>
    Number.isFinite(Number(n)) && n != null ? Math.round(n).toLocaleString('en-US') : '—',
  pct = (n) => number(n) + '%';
export function bytes(n, rate = false) {
  if (n == null || !Number.isFinite(+n)) return '—';
  let i = 0;
  while (n >= 1024 && i < (rate ? 2 : 4)) {
    n /= 1024;
    i++;
  }
  return (
    Number(Number(n).toFixed(i && n < 100 ? 1 : 0)) +
    ' ' +
    ['B', 'KB', 'MB', 'GB', 'TB'][i] +
    (rate ? '/s' : '')
  );
}
export const speed = (n) => bytes(n, true);
export function ago(date) {
  const m = Math.floor((Date.now() - Date.parse(date)) / 60000);
  return !Number.isFinite(m)
    ? '—'
    : m < 1
      ? '刚刚'
      : m < 60
        ? m + ' 分钟前'
        : m < 1440
          ? Math.floor(m / 60) + ' 小时前'
          : Math.floor(m / 1440) + ' 天前';
}
export function uptime(seconds) {
  if (seconds == null) return '—';
  return [
    Math.floor(seconds / 86400) + ' 天',
    Math.floor((seconds % 86400) / 3600) + ' 时',
    Math.floor((seconds % 3600) / 60) + ' 分',
  ]
    .slice(seconds < 86400 ? 1 : 0)
    .join(' ');
}
export const host = () =>
    state.metrics.hostname ||
    state.metrics.host?.hostname ||
    state.metrics.hostName ||
    location.hostname,
  elapsed = () =>
    uptime(
      state.metrics.uptimeSeconds ??
        state.metrics.uptimeSec ??
        state.metrics.uptime ??
        state.metrics.host?.uptime,
    );
export const bar = (n) =>
  `<div class="bar"><i style="width:${Math.min(100, Math.max(0, Number(n) || 0))}%"></i></div>`;
let graphId = 0;
export function chart(net = false) {
  const id = ++graphId,
    keys = net ? ['rx', 'tx'] : ['cpu', 'ram'],
    data = state.samples.slice(-30),
    peak = net ? Math.max(1, ...data.flatMap((s) => keys.map((k) => s[k]))) * 1.1 : 100;
  return `<svg class="chart" viewBox="0 0 500 112" preserveAspectRatio="none" aria-label="${net ? '下载和上传' : 'CPU 和内存'}近 30 次采样"><path d="M0 5H500M0 39H500M0 73H500M0 107H500" stroke="var(--line)" stroke-dasharray="4 4"/>${keys
    .map((key, i) => {
      const color = i ? 'var(--teal)' : 'var(--accent)',
        points = data.map((s, j) => [
          (500 * j) / Math.max(1, data.length - 1),
          107 - (s[key] * 102) / peak,
        ]);
      if (!points.length) return '';
      const path = points.map(([x, y], j) => (j ? `L${x} ${y}` : `M${x} ${y}`)).join(''),
        [x, y] = points.at(-1);
      return `<defs><linearGradient id="g${id}-${i}" x2="0" y2="1"><stop stop-color="${color}" stop-opacity=".2"/><stop offset="1" stop-color="${color}" stop-opacity=".01"/></linearGradient></defs><path d="${path}V107H0Z" fill="url(#g${id}-${i})"/><path d="${path}" stroke="${color}" stroke-width="2.3" stroke-linejoin="round" fill="none" vector-effect="non-scaling-stroke"/><circle cx="${x}" cy="${y}" r="3" fill="${color}"/>`;
    })
    .join('')}</svg>`;
}

let toastTimer;
export function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3500);
}
export const report = (error) => {
  if (error.status !== 401 && error.name !== 'AbortError') toast(error.message || '连接失败');
};
export async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const field = document.createElement('textarea');
    ($('dialog[open]') || document.body).append(field);
    field.value = text;
    field.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } finally {
      field.remove();
    }
    if (!ok) return window.prompt('请手动复制', text);
  }
  toast('已复制');
}
let explicitToken = '';
export function setToken(token) {
  explicitToken = token;
}
export async function api(path, method = 'GET', body, options = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.explicit && explicitToken) headers.Authorization = 'Bearer ' + explicitToken;
  const res = await fetch('/api/' + path, {
    method,
    headers,
    body: JSON.stringify(body),
    credentials: 'same-origin',
    cache: 'no-store',
    signal: options.signal,
    keepalive: !!options.keepalive,
  });
  if (!res.ok) {
    if (res.status === 401 && path !== 'auth/login') {
      explicitToken = '';
      emit('unauthorized');
    }
    if (res.status === 403 && options.explicit) explicitToken = '';
    const msg = (await res.json().catch(() => null))?.error;
    throw Object.assign(new Error(msg || '请求失败 ' + res.status), { status: res.status });
  }
  if (res.status === 204) return null;
  return options.image ? res.blob() : res.json();
}
export const post = (path, body = {}) => api(path, 'POST', body);
export const cancelJob = (jobId) => post(`ai/jobs/${encodeURIComponent(jobId)}/cancel`);
export const patchAntigravityMeta = (id, annotations) =>
  api('ai/sessions/antigravity/' + enc(id), 'PATCH', { annotations });
export function remoteStreamUrl({ fps = 6, quality = 65, maxWidth = 1280 } = {}) {
  return '/api/remote/stream?' + new URLSearchParams({ fps, quality, maxWidth });
}
export function remoteScreenshotUrl({ maxWidth, quality } = {}) {
  const query = new URLSearchParams({ t: Date.now() });
  if (maxWidth != null) query.set('maxWidth', maxWidth);
  if (quality != null) query.set('quality', quality);
  return '/api/remote/screenshot?' + query;
}
export function modal(title, html, submit, action = '确定') {
  const el = $('#modal');
  if (el.open) el.close();
  el.innerHTML = `<form class="stack"><div class="row"><h2>${esc(title)}</h2>${btn('close', 'x', '关闭')}</div>${html}<div class="bad" role="alert"></div>${submit ? `<button class="primary">${esc(action)}</button>` : ''}</form>`;
  $('[data-act=close]', el).onclick = () => el.close();
  const form = $('form', el);
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!submit) return;
    const button = $('.primary', form);
    button.disabled = true;
    try {
      await submit(Object.fromEntries(new FormData(form)));
      if (form.isConnected) el.close();
    } catch (err) {
      $('[role=alert]', form).textContent = err.message;
    } finally {
      button.disabled = false;
    }
  };
  el.showModal();
  return el;
}
export function confirmAction(title, message, fn) {
  modal(title, `<p>${esc(message)}</p>`, fn, '确认');
}
export function remoteCommand(path, body, done) {
  const remote = !state.health.auth?.local;
  const run = async ({ token } = {}) => {
    if (token) explicitToken = token.trim();
    const data = await api('remote/' + path, 'POST', { ...body, confirm: true }, { explicit: remote });
    done(data);
  };
  const need = remote && !explicitToken;
  if (!need && path === 'exec' && !remote) return run();
  modal(
    path === 'exec' ? '确认在远程电脑运行' : '确认锁定电脑',
    `<pre>${esc(body.command || '锁屏后需要在电脑上解锁。')}</pre>${need ? '<label>配对码<input required name="token" type="password" autocomplete="off"></label>' : ''}`,
    run,
    '确认执行',
  );
}
export async function send(body) {
  const result = await post('ai/send', body);
  emit('sent', result);
  toast('已提交给 ' + provider(body.provider));
  return result;
}
export async function refreshProductivity() {
  state.productivity = await api('productivity/state');
  emit('productivity');
}
export const cwdOptions = () =>
  state.boxes.map((box) => `<option value="${esc(box.path)}">${esc(box.name)}</option>`).join('');
export async function clipboard(action, text) {
  if (action === 'pull') await api('productivity/clipboard?pull=1');
  else await post('productivity/clipboard', { text, source: 'web', push: true });
  await refreshProductivity();
  toast(action === 'pull' ? '已从电脑拉取' : '已推送到电脑');
}
