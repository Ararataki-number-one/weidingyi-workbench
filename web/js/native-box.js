import {
  $,
  api,
  post,
  esc,
  enc,
  icon,
  modal,
  clipboard,
  copy,
  state,
  refreshProductivity,
} from './api.js';
import {
  invoke,
  listen,
  subscribe,
  saveNative,
  fail,
} from './native-bridge.js';
const query = new URLSearchParams(location.search),
  id = query.get('id'),
  widgets = query.get('kind') === 'widgets';
const main = $('main');
let box,
  subpath = '',
  files = [],
  collapsed = false,
  height = 304,
  debounce,
  revision = 0;
const button = (id, glyph, label) =>
  `<button id="${id}" title="${label}" aria-label="${label}">${icon(glyph, 16)}</button>`;
main.innerHTML = `<header>${icon(widgets ? 'todo' : 'folder')}<h2></h2>${button('reload', 'refresh', '刷新')}${button('fold', 'down', '折叠或展开')}</header>
<section>${
  widgets
    ? `<nav><button data-tab="todos">待办</button><button data-tab="notes">便签</button><button data-tab="clipboard">剪贴板</button></nav>
<form id="entry"><input required name="text" placeholder="添加待办">${button('submit', 'plus', '添加')}</form>`
    : `<div class="row">${button('up', 'back', '上一级')}<input type="search" placeholder="搜索当前目录">${button('create', 'plus', '新建文件')}${button('show', 'open', '在资源管理器中显示')}${button('ai', 'codex', '用 Codex 在此目录干活')}</div><small id="path"></small>`
}
<article></article></section><aside title="调整大小"></aside>`;
const list = $('article');
const absolute = (rel) =>
  box.path.replace(/[\\/]+$/, '') + '\\' + rel.replaceAll('/', '\\');
function render() {
  const term = $('input').value.trim().toLowerCase();
  list.innerHTML =
    files
      .map((f, i) =>
        f.name.toLowerCase().includes(term)
          ? `<button class="file" data-file="${i}" title="${esc(f.name)}">${icon(f.isDir ? 'folder' : 'file', 16)}<span>${esc(f.name)}</span></button>`
          : '',
      )
      .join('') || '<small>没有匹配的文件</small>';
}
async function load(path = subpath) {
  const ticket = ++revision;
  const data = await api(
    'deskbox/boxes/' + enc(id) + '/files?subpath=' + enc(path),
  );
  if (ticket !== revision) return;
  if (path !== subpath) $('input').value = '';
  files = data.files;
  subpath = path;
  $('#path').textContent = absolute(path);
  $('#up').disabled = !path;
  render();
}
async function reload() {
  if (widgets) {
    $('h2').textContent = '效率工具';
    await refreshProductivity();
    renderWidget();
    return;
  }
  box = (await api('deskbox/boxes')).boxes.find((b) => b.id === id);
  if (!box) return;
  $('h2').textContent = box.name;
  await load();
}
let tab = 'todos';
function renderWidget() {
  const items = state.productivity[tab];
  for (const b of document.querySelectorAll('[data-tab]'))
    b.classList.toggle('primary', b.dataset.tab === tab);
  $('#entry input').placeholder = {
    todos: '添加待办',
    notes: '写一条便签',
    clipboard: '推送到电脑',
  }[tab];
  list.innerHTML =
    (tab === 'clipboard' ? '<button id="pull">从电脑拉取</button>' : '') +
    items
      .map(
        (v, i) =>
          `<button data-index="${i}">${icon(tab === 'todos' ? (v.done ? 'check' : 'todo') : tab === 'notes' ? 'file' : 'copy', 15)}<span>${esc(tab === 'notes' ? v.title + ' · ' + v.content : v.text)}</span></button>`,
      )
      .join('');
}
async function add(text) {
  if (tab === 'clipboard') await clipboard('push', text);
  else
    await post(
      'productivity/' + tab,
      tab === 'todos' ? { text } : { title: text.slice(0, 18), content: text },
    );
  await reload();
}
function save() {
  clearTimeout(debounce);
  debounce = setTimeout(async () => {
    try {
      const w = window.__TAURI__.window.getCurrentWindow();
      const { x, y } = await w.outerPosition();
      if (!collapsed) height = Math.max(180, innerHeight);
      const prior = state.desktop.nativeBoxes?.[id];
      await saveNative({
        nativeBoxes: {
          [id]: { ...prior, x, y, width: innerWidth, height, collapsed },
        },
      });
    } catch (err) {
      fail(err);
    }
  }, 320);
}
function fold() {
  main.classList.toggle('collapsed', collapsed);
}
async function init() {
  const { getCurrentWindow, LogicalSize } = window.__TAURI__.window;
  const w = getCurrentWindow();
  const prefs = (await api('state/desktop'))?.nativeBoxes?.[id];
  collapsed = !!prefs?.collapsed;
  height = Number(prefs?.height) || 304;
  fold();
  $('header').onmousedown = (e) => {
    if (e.button === 0 && !e.target.closest('button'))
      w.startDragging().catch(fail);
  };
  $('aside').onmousedown = (e) => {
    e.preventDefault();
    w.startResizeDragging('SouthEast').catch(fail);
  };
  await w.onMoved(save);
  await w.onResized(save);
  if (!widgets) {
    $('input').oninput = render;
    list.ondblclick = async (e) => {
      const f = files[e.target.closest('[data-file]')?.dataset.file];
      if (!f) return;
      try {
        if (f.isDir) await load(f.relPath);
        else
          await invoke('open_box_file', { relative: f.relPath }).catch(() =>
            post('deskbox/open', { targetPath: absolute(f.relPath) }),
          );
      } catch (err) {
        fail(err);
      }
    };
  } else
    $('#entry').onsubmit = async (e) => {
      e.preventDefault();
      const field = $('#entry input');
      try {
        await add(field.value);
        field.value = '';
      } catch (err) {
        fail(err);
      }
    };
  main.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.id === 'fold') {
        if (!collapsed) height = Math.max(180, innerHeight);
        collapsed = !collapsed;
        fold();
        await w.setSize(new LogicalSize(innerWidth, collapsed ? 44 : height));
        save();
      }
      if (b.id === 'reload') await reload();
      if (b.id === 'up') await load(subpath.split('/').slice(0, -1).join('/'));
      if (b.id === 'show')
        await post('deskbox/open', { targetPath: absolute(subpath) });
      if (b.id === 'ai')
        await invoke('open_main_route', {
          route: '#ai',
          cwd: absolute(subpath),
        });
      if (b.id === 'create')
        modal(
          '新建文件',
          '<input required name="name" placeholder="文件名"><textarea name="content" placeholder="内容"></textarea>',
          async (fields) => {
            await post('deskbox/new-file', {
              boxId: id,
              subpath,
              ...fields,
              overwrite: false,
            });
            await load();
          },
        );
      if (b.dataset.tab) {
        tab = b.dataset.tab;
        $('#entry input').value = '';
        renderWidget();
      }
      if (b.id === 'pull') {
        await clipboard('pull');
        await reload();
      }
      if (b.dataset.index) {
        const item = state.productivity[tab][b.dataset.index];
        if (tab === 'todos') {
          await api('productivity/todos/' + enc(item.id), 'PATCH', {
            done: !item.done,
          });
          await reload();
        } else if (tab === 'notes')
          modal(
            '编辑便签',
            `<input required name="title" value="${esc(item.title)}"><textarea required name="content">${esc(item.content)}</textarea>`,
            async (body) => {
              await api('productivity/notes/' + enc(item.id), 'PATCH', body);
              await reload();
            },
          );
        else await copy(item.text);
      }
    } catch (err) {
      fail(err);
    }
  };
  subscribe((name) => {
    if (
      widgets
        ? ['todo', 'note', 'clipboard_update'].includes(name)
        : ['file', 'boxes'].includes(name)
    )
      reload().catch(fail);
  });
  await listen('native-refresh', () => reload().catch(fail));
  await reload();
}
if (window.__TAURI_INTERNALS__) init().catch(fail);
