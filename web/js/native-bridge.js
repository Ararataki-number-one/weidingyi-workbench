import { $, api, post, icon, esc, state, toast, themes } from './api.js';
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
function save(patch, keepalive = false) {
  return navigator.locks.request('weidingyi.layout', async () => {
    const current = await api('state/desktop');
    const next = await invoke('merge_layout', { current, patch });
    await api('state/desktop', 'PUT', next, { keepalive });
    channel.postMessage({ name: 'layout', data: next });
    return next;
  });
}
export function saveWeb(value, leaving) {
  return save(
    Object.fromEntries(
      Object.entries(value).filter(([key]) => !key.startsWith('native')),
    ),
    leaving,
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
  listen('native-route', async ({ route, cwd, action }) => {
    const checkUpdate = action === 'check-update';
    const view = checkUpdate ? 'settings' : route.slice(1) || 'overview';
    await navigate({ view, cwd });
    if (checkUpdate) $('#btn-check-update')?.click();
    if (view === 'desktop') $('#view [data-act="add"]')?.click();
  }).catch(fail);
  listen('native-result', (target) => navigate(
    ['codex', 'antigravity'].includes(target.provider)
      ? {view:'ai', provider:target.provider, id:target.id}
      : {view:'desktop', target},
  )).catch(fail);
  listen('native-widget', (kind) => toggleKind(kind).catch(fail)).catch(fail);
  listen('native-status', status).catch(fail);
}

const kinds = {folder:'文件夹', notes:'随记', todo:'待办', music:'音乐', weather:'天气'};
export const materials = {mica:'云母深色', acrylic:'亚克力通透', theme:'跟随工作台主题'};
function active(layout, kind) {
  return layout.nativeKinds?.[kind] ?? (kind === 'folder' ||
    (['notes','todo'].includes(kind) && layout.nativeWidgets !== false));
}
async function toggleKind(kind, enabled) {
  if (!Object.hasOwn(kinds, kind)) return;
  const layout = await api('state/desktop') || {};
  const on = enabled ?? !active(layout, kind);
  await saveNative({nativeKinds:{[kind]:on}});
  if (on && !(await invoke('desktop_status')).boxes) await invoke('toggle_deskboxes');
  await invoke('sync_deskboxes');
  await status();
}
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
async function status() {
  const card = $('#native-controls');
  if (!card) return;
  const s = await invoke('desktop_status');
  const layout = await api('state/desktop') || {};
  for (const el of card.querySelectorAll('input[type=checkbox][name]'))
    el.checked = Object.hasOwn(kinds, el.name) ? active(layout, el.name) : s[el.name];
  const folders = (await api('deskbox/boxes')).boxes;
  $('.mappings', card).innerHTML = folders.map(({name,id},i)=>{
    const pref = layout.nativeBoxes?.[id];
    const enabled = pref?.enabled ?? (i===0 || !!pref || !['scratch','documents'].includes(id));
    return `<label class="row">${esc(name)}<input type="checkbox" data-folder="${esc(id)}" ${enabled?'checked':''}></label>`;
  }).join('') || '<button type="button" data-add>添加文件夹</button>';
  $('select',card).value = layout.nativeMaterial || 'mica';
  $('input[name=city]', card).value = layout.nativeCity || '';
  $('small', card).textContent = s.unavailable?.length
    ? '未能注册快捷键 ' + s.unavailable.join('、')
    : 'Alt+D 聚焦搜索　Alt+I 灵动岛　Alt+Space 主工作台';
}
export function controls(main) {
  if (state.view !== 'settings' || !$('.appearances', main) || $('#native-controls')) return;
  const card = document.createElement('section');
  card.id = 'native-controls';
  card.className = 'bento stack';
  card.innerHTML = '<h2>原生桌面</h2><small></small>' +
    Object.entries({island:'屏幕顶部灵动岛', boxes:'全部桌面盒子', ...kinds, auto:'Windows 开机静默自启'})
    .map(([k,label])=>`<label class="row">${label}<input type="checkbox" role="switch" name="${k}"></label>`).join('') +
    '<details><summary>选择桌面文件夹</summary><div class="mappings"></div></details>' +
    '<label class="row">桌面材质<select name="material">' +
    Object.entries(materials).map(([k,v])=>`<option value="${k}">${v}</option>`).join('') +
    '</select></label><label class="row">天气城市<input name="city" maxlength="100" placeholder="北京"></label>' +
    '<button type="button" class="action">刷新桌面盒子</button>';
  main.prepend(card);
  card.onchange = async ({target:t}) => {
    t.disabled = true;
    try {
      if (t.dataset.folder) {
        const id = t.dataset.folder;
        const layout = await api('state/desktop');
        await saveNative({nativeBoxes:{[id]:{...layout.nativeBoxes?.[id],enabled:t.checked}}});
        if (t.checked) await toggleKind('folder',true);
        else await invoke('sync_deskboxes');
      }
      else if (t.name === 'material') await saveNative({nativeMaterial:t.value});
      else if (t.name === 'city') await saveNative({nativeCity:t.value.trim()});
      else if (Object.hasOwn(kinds, t.name)) await toggleKind(t.name, t.checked);
      else await invoke({island:'toggle_island',boxes:'toggle_deskboxes',auto:'set_autostart'}[t.name],
        t.name === 'auto' ? {enabled:t.checked} : {});
    } catch(e) { fail(e); }
    finally { t.disabled = false; await status(); }
  };
  $('.mappings',card).onclick = e=>{
    if (e.target.hasAttribute('data-add')) invoke('open_main_route',{route:'#desktop'}).catch(fail);
  };
  $('button.action',card).onclick = () => invoke('sync_deskboxes').then(()=>toast('桌面盒子已刷新')).catch(fail);
  status().catch(fail);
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
