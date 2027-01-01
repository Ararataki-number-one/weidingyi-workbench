import { $, api, post, icon, esc, state, toast, themes, on } from './api.js';
import { followTitlebar } from './titlebar.js';
export const invoke = (command, args) =>
  window.__TAURI_INTERNALS__.invoke(command, args);
export const listen = (name, fn) =>
  window.__TAURI__.event.listen(name, (e) => fn(e.payload));
export const fail = (e) => toast(e?.message || String(e));
const channel = new BroadcastChannel('weidingyi.desktop');
const subscribers = new Set();
function dispatch({ name, data }) {
  if (name === 'layout') {
    state.desktop = data || {};
    document.documentElement.dataset.theme = Object.hasOwn(themes, data?.theme)
      ? data.theme
      : 'system';
  }
  for (const fn of subscribers) fn(name, data);
}
channel.onmessage = (e) => {
  if (subscribers.size) dispatch(e.data);
};
export function subscribe(fn) {
  subscribers.add(fn);
  api('state/desktop')
    .then((data) => dispatch({ name: 'layout', data }))
    .catch(fail);
}
async function save(patch) {
  // Rust owns the write after IPC dispatch, including during page unload.
  const next = await invoke('save_desktop', { patch });
  channel.postMessage({ name: 'layout', data: next });
  return next;
}
export function saveWeb(value) {
  return save(
    Object.fromEntries(
      Object.entries(value).filter(([key]) => !key.startsWith('native')),
    ),
  );
}
export async function saveNative(patch) {
  const data = await save(patch);
  if (subscribers.size) dispatch({ name: 'layout', data });
}
let timer;
export function syncBoxes() {
  clearTimeout(timer);
  timer = setTimeout(() => invoke('sync_deskboxes').catch(fail), 150);
}
export function forward(name, data) {
  if (name === 'state_update') {
    if (data.key === 'desktop')
      channel.postMessage({ name: 'layout', data: data.value });
    if (data.key === 'boxes') syncBoxes();
    if (['file', 'note', 'todo', 'boxes'].includes(data.key))
      channel.postMessage({ name: data.key });
  } else if (['metrics', 'island_update', 'clipboard_update'].includes(name))
    channel.postMessage({ name, data });
}
export function installWindowsUpdate(installerPath) {
  return invoke('install_windows_update', { installerPath });
}
export function connect(navigate) {
  followTitlebar({
    getTheme: () => state.desktop.theme,
    onLayout: apply => on('layout', apply),
    setDark: dark => invoke('set_titlebar', { dark }),
    onError: fail,
  });
  listen('native-route', async ({ route, cwd, action }) => {
    const checkUpdate = action === 'check-update';
    const view = checkUpdate ? 'settings' : route.slice(1) || 'overview';
    await navigate({ view, cwd, target: checkUpdate ? 'app-update' : undefined });
    if (checkUpdate) $('#btn-check-update')?.click();
    if (view === 'desktop') $('#view [data-act="add"]')?.click();
  }).catch(fail);
  listen('native-error', fail).catch(fail);
  listen('native-status', refreshStatus).catch(fail);
  window.addEventListener('focus', refreshStatus);
}

export const materials = {mica:'云母深色', acrylic:'亚克力通透', theme:'跟随工作台主题'};
export function followMaterial() {
  const scheme = matchMedia('(prefers-color-scheme: dark)');
  let last;
  function apply() {
    const {nativeMaterial, theme} = state.desktop;
    const style = nativeMaterial || 'mica';
    const dark = style !== 'theme' || theme === 'obsidianDark' ||
      (theme === 'system' && scheme.matches);
    if (last === style + dark) return;
    last = style + dark;
    document.body.dataset.material = style;
    document.body.classList.toggle('light', !dark);
    invoke('set_material', {acrylic:style === 'acrylic', dark}).catch(fail);
  }
  scheme.onchange = apply;
  subscribe(name => { if (name === 'layout') apply(); });
}
let revision = 0;
function refreshStatus() {
  document.querySelector('.engine-hub')?.dispatchEvent(new Event('engine-status'));
  const card = $('#native-controls');
  if (card) status(card).catch(fail);
}

export const desktopStatus = () => invoke('desktop_status');
export const installDeskboxWidget = (widgetId = 'workbench') =>
  invoke('install_deskbox_widget', { widgetId });

// Only mounted in the desktop webview. Both hubs use delegated controls
// so a refreshed widget list can reuse the same native status.
export function bindEngine(root, engine, reload) {
  if (!root.isConnected) return;
  let running, busy = false, ticket = 0;
  const island = engine === 'island';
  const commands = new Map([
    ['power', () => island ? invoke('toggle_island') : invoke('set_deskbox_running', { enabled: !running })],
    ['preferences', () => invoke('open_island_preferences')],
    ['visibility', () => invoke('toggle_deskboxes')],
    ['folder', () => invoke('new_deskbox_folder')],
    ['settings', () => invoke('open_deskbox_settings')],
    ['install', button => installDeskboxWidget(button.dataset.widget)],
  ]);
  const badge = $('[data-engine-status]', root);
  async function refresh() {
    const id = ++ticket;
    try {
      const info = await desktopStatus();
      if (ticket !== id || !root.isConnected) return;
      running = island ? info.island : info.boxes;
      const missing = !running && info[engine + 'Installed'] === false;
      badge.textContent = running ? '运行中' : missing ? '未安装' : '已停止';
      badge.classList.toggle('is-live', !!running);
      $('[data-native="power"]', root).textContent = (running ? '停用' : '启动') + (island ? '灵动岛' : '引擎');
      root.dataset.engineReady = String(!missing);
    } catch (err) {
      if (ticket !== id) return;
      badge.textContent = '引擎状态不可用';
      badge.classList.remove('is-live');
      root.dataset.engineReady = 'false';
      fail(err);
    }
  }
  root.addEventListener('engine-status', refresh);
  root.addEventListener('click', async e => {
    const button = e.target.closest('[data-native]');
    if (!button || busy || root.dataset.engineReady !== 'true') return;
    busy = true;
    root.classList.add('engine-busy');
    try {
      await commands.get(button.dataset.native)(button);
      if (button.dataset.native === 'install') toast('已提交导入，请在格子工坊确认放到桌面');
      if (root.isConnected) reload?.();
    } catch (err) {
      fail(err);
    } finally {
      await refresh();
      root.classList.remove('engine-busy');
      busy = false;
    }
  });
  refresh();
}

async function status(card) {
  const ticket = ++revision;
  const s = await invoke('desktop_status');
  if (ticket !== revision || !card.isConnected) return;
  for (const name of ['island', 'deskbox']) {
    const section = $(`[data-engine="${name}"]`, card);
    const installed = s[name + 'Installed'];
    const running = name === 'island' ? s.island : s.boxes;
    const label = $('[role="status"]', section);
    label.textContent = running ? '● 运行中' : installed ? '○ 已停止' : '未安装';
    label.style.color = running ? 'var(--accent)' : 'var(--sub)';
    const toggle = $('input', section);
    toggle.checked = running;
    toggle.disabled = !running && !installed;
    for (const button of section.querySelectorAll('button')) {
      button.disabled = !installed ||
        (button.dataset.command === 'install_deskbox_widget' && !s.widgetPackaged);
    }
  }
  $('[data-missing-widget]', card).hidden = s.widgetPackaged;
  const auto = $('input[name="auto"]', card);
  auto.checked = s.auto;
  auto.disabled = false;
}

export function controls(main) {
  if (state.view !== 'settings' || !$('.appearances', main) || $('#native-controls', main)) return;
  const card = document.createElement('section');
  card.id = 'native-controls';
  card.className = 'bento stack';
  card.setAttribute('aria-labelledby', 'native-title');
  card.innerHTML = `
    <div class="row wrap"><h2 id="native-title">原生三合一引擎总控</h2>
      <small><kbd>Alt + Space</kbd> 唤起或隐藏工作台</small>
    </div>
    <div class="stack" data-engine="island">
      <label class="row wrap">
        <strong>NodeLane Island 原生灵动岛</strong>
        <span class="tools"><small role="status">检测中…</small>
          <input type="checkbox" role="switch" name="island" disabled>
        </span>
      </label>
      <div class="tools wrap">
        <button type="button" class="primary" data-command="open_island_preferences" disabled>打开插件商店与偏好设置</button>
      </div>
    </div>
    <div class="stack" data-engine="deskbox" style="border-top:1px solid var(--line);padding-top:14px">
      <label class="row wrap">
        <strong>DeskBox 原生 WinUI 3 桌面引擎</strong>
        <span class="tools"><small role="status">检测中…</small>
          <input type="checkbox" role="switch" name="deskbox" disabled>
        </span>
      </label>
      <div class="tools wrap">
        <button type="button" class="action" data-command="toggle_deskboxes" disabled>显隐桌面盒</button>
        <button type="button" class="action" data-command="new_deskbox_folder" disabled>新建文件夹盒</button>
        <button type="button" class="action" data-command="open_deskbox_settings" disabled>打开 DeskBox 设置</button>
        <button type="button" class="action" data-command="install_deskbox_widget" disabled>安装 Undef AI 小组件</button>
      </div>
      <small data-missing-widget hidden>当前安装包未包含 Undef AI 小组件。</small>
      <small>在格子工坊点击「放到桌面」。若显示离线，请在该格子的「组件设置 → 权限与安全」中开启「局域网与本地服务」。</small>
    </div>
    <label class="row" style="border-top:1px solid var(--line);padding-top:14px">
      <span><strong>开机静默自启</strong><br>
        <small>登录 Windows 后，Undef 会在后台启动 Hub 和已开启的原生引擎。</small>
      </span>
      <input type="checkbox" name="auto" disabled>
    </label>`;
  main.prepend(card);

  async function execute(command, args) {
    if (card.inert) return;
    card.inert = true;
    card.setAttribute('aria-busy', 'true');
    try {
      await invoke(command, args);
    } catch (err) {
      fail(err);
    } finally {
      await status(card).catch(fail);
      card.inert = false;
      card.removeAttribute('aria-busy');
    }
  }
  card.onchange = ({ target }) => {
    const commands = {
      island: 'toggle_island',
      deskbox: 'set_deskbox_running',
      auto: 'set_autostart',
    };
    execute(commands[target.name], target.name === 'island' ? {} : { enabled: target.checked });
  };
  card.onclick = ({ target }) => {
    const button = target.closest('button[data-command]');
    if (button) execute(button.dataset.command);
  };
  refreshStatus();
}

// Request only visible shell icons, in bounded batches.
export function shellIcons(root) {
  const queue = new Set();
  let busy = false;
  async function flush() {
    if (busy) return;
    busy = true;
    try {
      while (queue.size) {
        const batch = [...queue].slice(0, 24);
        batch.forEach(el=>queue.delete(el));
        const keys = batch.map(el=>el.dataset.shell);
        const images = await invoke('shell_icons', {keys});
        images.forEach((bytes,i)=>{
          if (!bytes || !batch[i].isConnected) return;
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 32;
          canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(bytes),32),0,0);
          batch[i].replaceChildren(canvas);
          observer.unobserve(batch[i]);
        });
      }
    } catch (e) { fail(e); }
    finally { busy = false; }
  }
  const observer = new IntersectionObserver(entries=>{
    for (const {target,isIntersecting} of entries)
      if (isIntersecting && target.isConnected) queue.add(target);
      else queue.delete(target);
    flush();
  }, {root});
  return () => {
    observer.disconnect();
    queue.clear();
    root.querySelectorAll('[data-shell]').forEach(el=>observer.observe(el));
  };
}

export const eq = '<span class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>';
export const cover = '<span class="cover"></span>';
export function transport(box=false) {
  return `<div class="transport">
    <button data-control="prev" title="上一首">${icon('skip',20)}</button>
    <button data-control="play_pause" title="播放或暂停"></button>
    <button data-control="next" title="下一首">${icon('skip',20)}</button>
    ${box ? '<button id="volumeButton" title="音量">🔊</button>' : ''}
  </div>`;
}
export const progress = '<div class="timeline"><progress max="1" value="0"></progress><small class="elapsed"></small><small class="duration"></small></div>';
export const volume = '<label class="volume"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 9h4l5-5v16l-5-5H3zM15 8q4 4 0 8m3-11q7 7 0 14"/></svg><input type="range" min="0" max="100" aria-label="音量"><output></output></label>';
const stamp = v => Math.floor(v/60) + ':' + String(Math.floor(v%60)).padStart(2,'0');
export function mediaPlayer() {
  let song = {}, updated = Date.now(), request, changing = false;
  function position() {
    const duration = song.durationSec || 0;
    const pos = Math.min(duration, (song.positionSec || 0) + (song.playing ? (Date.now()-updated)/1000 : 0));
    if (!$('.timeline')) return;
    $('.elapsed').textContent = stamp(pos);
    $('.duration').textContent = stamp(duration);
    $('progress').value = duration ? pos/duration : 0;
  }
  function level(n) {
    const field = $('.volume input');
    if (!field) return;
    field.value = n;
    field.style.setProperty('--level', n + '%');
    $('.volume output').textContent = n + '%';
  }
  function paint() {
    const mime = /^image\/(?:png|jpeg|webp|bmp|gif)$/i.test(song.coverMime) ? song.coverMime : 'image/jpeg';
    const src = song.coverBase64 ? 'url("data:' + mime + ';base64,' + song.coverBase64 + '")' : '';
    document.querySelectorAll('.cover').forEach(el=>el.style.backgroundImage = src);
    document.querySelectorAll('.track').forEach(el=>el.textContent = song.title || '暂无播放');
    if ($('.artist')) $('.artist').textContent = song.artist || song.album || 'Windows';
    document.body.classList.toggle('playing', !!song.playing);
    const key = $('.transport [data-control=play_pause]');
    if (key) key.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.7" fill="none"><path d="' +
      (song.playing ? 'M5 3h4v18H5zM15 3h4v18h-4z' : 'M5 3v18l15-9z') + '"/></svg>';
    position();
    if (!changing) level(song.volume ?? 0);
  }
  async function refresh() {
    if (request) return request;
    request = api('media/now-playing').then(v=>{ song=v; updated=Date.now(); paint(); })
      .catch(fail).finally(()=>request=null);
    return request;
  }
  async function control(body) {
    await post('media/control',body);
    await request;
    await refresh();
  }
  document.addEventListener('click', e=>{
    const action = e.target.closest('[data-control]')?.dataset.control;
    if (action) control({action}).catch(fail);
  });
  document.addEventListener('input', ({target})=>{
    if (target.matches('.volume input')) { changing=true; level(target.value); }
  });
  document.addEventListener('change', ({target})=>{
    if (target.matches('.volume input'))
      control({action:'volume', volume:Number(target.value)}).catch(fail).finally(()=>{changing=false;paint();});
  });
  refresh();
  setInterval(()=>{ if (!document.hidden && $('.cover')) refresh(); }, 5000);
  setInterval(position,1000);
  paint.refresh = refresh;
  return paint;
}

export const deg = n => (n == null ? '—' : Math.round(n)) + '°';
export const hm = time => time?.slice(11,16) || '—';
export const chance = h => h?.precipitationProbability == null ? '—' : h.precipitationProbability + '%';
let iconIndex = 0;
export function sky(v={}, size=22) {
  const code = v.code;
  const night = v.time && (+v.time.slice(11,13) < 6 || +v.time.slice(11,13) >= 19);
  const rain = code >= 51 && !(code>=71 && code<=77);
  const id = 'cloud' + ++iconIndex;
  return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" role="img" aria-label="${esc(v.text || '天气')}">
    <defs>
      <linearGradient id="${id}" x2="0" y2="1"><stop stop-color="#fff"/><stop offset="1" stop-color="#a8c8e1"/></linearGradient>
      <radialGradient id="sun${id}"><stop stop-color="#ffef85"/><stop offset="1" stop-color="#ff990e"/></radialGradient>
    </defs>
    ${code != null && code < 3 ? `<g transform="${code>0?'translate(0 -2) scale(.76)':''}">${night
      ? '<path fill="#d9f4ff" d="M20 5A19 19 0 1 0 43 29Q19 34 20 5"/>'
      : `<circle cx="24" cy="24" r="17" fill="url(#sun${id})"/>`}</g>` : ''}
    ${code !== 0 ? `<path transform="translate(0 ${rain ? 0 : 5})" fill="url(#${id})" d="M12 32a9.6 9.6 0 0 1 0-19 13 13 0 0 1 25 1 9 9 0 0 1 0 18Z"/>` : ''}
    ${rain ? '<path stroke="#81d5f9" stroke-width="3.3" d="M15 35l-3 9m14-9-3 9m14-9-3 9"/>' : code>=71 ? '<path fill="white" d="M10 40h4v4h-4zM22 40h4v4h-4zM34 40h4v4h-4z"/>' : ''}
  </svg>`;
}
export function forecast(render) {
  let city, revision=0;
  async function refresh() {
    const ticket = ++revision;
    const data = await api('weather' + (city ? '?city='+encodeURIComponent(city) : ''));
    if (ticket===revision) render(data);
  }
  subscribe(name=>{
    if (name !== 'layout' || city === (state.desktop.nativeCity || '')) return;
    city = state.desktop.nativeCity || '';
    refresh().catch(fail);
  });
  setInterval(()=>{if (!document.hidden) refresh().catch(fail);}, 15*60*1000);
  return refresh;
}
