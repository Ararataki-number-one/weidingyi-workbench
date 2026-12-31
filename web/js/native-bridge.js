import { $, api, state, toast, themes } from './api.js';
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
  dispatch({ name: 'layout', data });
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
export function connect(navigate) {
  listen('native-route', async ({ route, cwd }) => {
    const view = route.slice(1) || 'overview';
    await navigate({ view, cwd });
    if (view === 'desktop') $('#view [data-act="add"]')?.click();
  }).catch(fail);
  listen('native-status', status).catch(fail);
}
async function status() {
  const card = $('#native-controls');
  if (!card) return;
  const s = await invoke('desktop_status');
  s.widgets = (await api('state/desktop'))?.nativeWidgets !== false;
  for (const el of card.querySelectorAll('input')) el.checked = s[el.name];
}
export function controls(main) {
  if (
    state.view !== 'settings' ||
    !$('.appearances', main) ||
    $('#native-controls')
  )
    return;
  const card = document.createElement('section');
  card.id = 'native-controls';
  card.className = 'bento stack';
  card.innerHTML =
    '<h2>原生桌面融合控制</h2>' +
    Object.entries({
      island: '屏幕顶部灵动岛',
      boxes: '桌面壁纸整理盒子',
      widgets: '效率组件 · 待办、便签与剪贴板',
      auto: 'Windows 开机静默自启',
    })
      .map(
        ([k, label]) =>
          '<label class="row">' +
          label +
          '<input type="checkbox" role="switch" name="' +
          k +
          '"></label>',
      )
      .join('') +
    '<button type="button" class="action">在桌面刷新 / 重载所有盒子</button>';
  main.prepend(card);
  card.onchange = async ({ target: t }) => {
    t.disabled = true;
    try {
      if (t.name === 'widgets') {
        await save({ nativeWidgets: t.checked });
        await invoke('sync_deskboxes');
        return;
      }
      await invoke(
        {
          island: 'toggle_island',
          boxes: 'toggle_deskboxes',
          auto: 'set_autostart',
        }[t.name],
        t.name === 'auto' ? { enabled: t.checked } : {},
      );
    } catch (e) {
      fail(e);
    } finally {
      t.disabled = false;
      await status();
    }
  };
  $('button', card).onclick = () =>
    invoke('sync_deskboxes')
      .then(() => toast('桌面盒子已刷新'))
      .catch(fail);
  status().catch(fail);
}
