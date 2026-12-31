import {
  $,
  $$,
  state,
  api,
  post,
  emit,
  esc,
  enc,
  icon,
  btn,
  ago,
  bytes,
  modal,
  confirmAction,
  report,
  toast,
  send,
  clipboard,
  copy,
  refreshProductivity,
} from './api.js';

const folders = new Map();
const nameOf = (t) => t.text ?? t.title ?? t.content;
const bodyOf = (n) => n.content ?? n.body ?? n.text;
const directory = (f) =>
  f.isDirectory || f.isDir || ['directory', 'dir', 'folder'].includes(f.type ?? f.kind);
const parts = (path) =>
  String(path || '')
    .split(/[\\/]/)
    .filter(Boolean);
function absolute(base, path) {
  const sep = base.includes('\\') ? '\\' : '/';
  return path ? base.replace(/[\\/]$/, '') + sep + parts(path).join(sep) : base;
}
function renderFiles(el, filter = '') {
  const folder = folders.get(el.dataset.box);
  const files = folder.files;
  $('.files', el).innerHTML =
    files
      .map((file, i) => {
        if (!file.name.toLowerCase().includes(filter.toLowerCase())) return '';
        const dir = directory(file);
        return `<button class="file-row" data-act="entry" data-index="${i}" title="${esc(file.name)}">
      <span class="${dir ? 'blue' : 'sub'}">${icon(dir ? 'folder' : 'file', 20)}</span>
      <span class="ellipsis grow">${esc(file.name)}</span><small>${dir ? '文件夹' : bytes(file.size ?? file.sizeBytes)}</small>
      ${icon(dir ? 'next' : 'open', 14)}</button>`;
      })
      .join('') || '<small class="empty">没有匹配的文件</small>';
}
async function load(el, path = '', target) {
  const id = el.dataset.box;
  const folder = { path, files: [] };
  folders.set(id, folder);
  const segments = parts(path);
  $('input', el).value = '';
  $('.crumbs', el).innerHTML = ['根目录', ...segments]
    .map((s, i) => `<button data-act="crumb" data-depth="${i}">${esc(s)}</button>`)
    .join(icon('next', 13));
  $('.files', el).textContent = '读取中…';
  try {
    const { files } = await api('deskbox/boxes/' + enc(id) + '/files?subpath=' + enc(path));
    if (folders.get(id) !== folder || !el.isConnected) return;
    folder.files = files;
    renderFiles(el);
    if (target) highlight($$('.file-row', el).find((row) => files[row.dataset.index]?.name === target) || el);
  } catch (err) {
    $('.files', el).textContent = err.message;
  }
}
function highlight(el) {
  if (!el) return;
  el.scrollIntoView({ block: 'center' });
  el.classList.add('highlight');
  setTimeout(() => el.classList.remove('highlight'), 2600);
}
export function boxesView(target) {
  const area = $('#folders');
  if (!area) return;
  area.innerHTML =
    state.boxes
      .map(
        (box) => `<section class="bento stack folder" data-box="${esc(box.id)}">
    <div class="row"><h2 class="grow">${icon('folder')}<span class="ellipsis">${esc(box.name)}</span></h2>
    ${btn('cwd', 'codex', '用 Codex 在此目录干活') + btn('explorer', 'open', '打开资源管理器') + btn('new-file', 'plus', '新建文件') + btn('remove', 'trash', '移除映射')}</div>
    <small class="break">${esc(box.path)}</small><div class="crumbs"></div>
    <input placeholder="筛选当前目录…" type="search" aria-label="筛选当前目录">
    <div class="files"></div></section>`,
      )
      .join('') || '<button class="bento empty" data-act="add">添加电脑上的文件夹映射</button>';
  for (const el of $$('.folder', area)) {
    const id = el.dataset.box;
    const match = target?.kind === 'file' && target.id.startsWith(id + '/');
    const path = match ? parts(target.id.slice(id.length + 1)) : [];
    const name = path.pop();
    load(el, match ? path.join('/') : folders.get(id)?.path, name);
  }
}
export function refreshFiles() {
  for (const el of $$('#folders .folder')) {
    const filter = $('input', el).value;
    load(el, folders.get(el.dataset.box)?.path).then(() => {
      if (!$('input', el).value && filter) {
        $('input', el).value = filter;
        renderFiles(el, filter);
      }
    });
  }
}
export function widgets(target) {
  if (!$('#widgets')) return;
  const { todos, notes, clipboard: clips } = state.productivity;
  $('#todos').innerHTML =
    todos
      .map(
        (t) => `<div class="item" data-type="todos" data-id="${esc(t.id)}">
    <div class="row"><input type="checkbox" data-act="done" aria-label="完成待办" ${t.done || t.completed ? 'checked' : ''}>
    <span class="grow break">${esc(nameOf(t))}</span>${btn('delete', 'trash', '删除待办')}</div>
    <div class="tools">${btn('dispatch', 'codex', '派发给 Codex', 'data-provider="codex"', 'Codex')}
      ${btn('dispatch', 'antigravity', '派发给 Antigravity', 'data-provider="antigravity"', 'Antigravity')}</div>
    </div>`,
      )
      .join('') || '<small>暂无待办</small>';
  $('#notes').innerHTML =
    [...notes]
      .sort((a, b) => Number(b.pinned) - Number(a.pinned))
      .map(
        (n) => `<div class="item" data-type="notes" data-id="${esc(n.id)}">
    <div class="row"><b class="grow ellipsis">${esc(n.title || '未命名')}</b>
    ${btn('pin', 'pin', n.pinned ? '取消置顶' : '置顶', `aria-pressed="${!!n.pinned}"`) + btn('edit', 'file', '编辑') + btn('delete', 'trash', '删除便签')}</div>
    <p class="break">${esc(bodyOf(n))}</p><small>${ago(n.updatedAt)}</small></div>`,
      )
      .join('') || '<small>暂无便签</small>';
  $('#clipboard').innerHTML =
    clips
      .map(
        (c) => `<div class="item" data-type="clipboard" data-id="${esc(c.id)}">
    <p class="break">${esc(c.text)}</p><div class="row"><small class="grow">${esc(c.source)} · ${ago(c.updatedAt || c.createdAt)}</small>
    ${btn('copy', 'copy', '复制') + btn('push', 'screen', '推送到电脑') + btn('delete', 'trash', '删除剪贴板记录')}</div></div>`,
      )
      .join('') || '<small>暂无剪贴板记录</small>';
  if (target)
    highlight(
      $$('#widgets .item').find(
        (el) => el.dataset.type === target.kind + 's' && el.dataset.id === String(target.id),
      ),
    );
}
async function change(type, body, id, remove = false) {
  await api(
    'productivity/' + type + (id != null ? '/' + enc(id) : ''),
    remove ? 'DELETE' : id != null ? 'PATCH' : 'POST',
    body,
  );
  await refreshProductivity();
}
function edit(raw) {
  const note = raw || {};
  modal(
    note.id ? '编辑便签' : '新建便签',
    `<input name="title" required placeholder="标题" value="${esc(note.title)}">
    <textarea required rows="6" name="content" placeholder="写下想法…">${esc(bodyOf(note))}</textarea>`,
    ({ title, content }) => change('notes', { title, content, body: content }, note.id),
    '保存',
  );
}
async function boxesChanged() {
  state.boxes = (await api('deskbox/boxes')).boxes;
  if (window.__TAURI_INTERNALS__) import('./native-bridge.js').then(m => m.syncBoxes());
  boxesView();
}
async function action(b) {
  const { act, index, depth, provider } = b.dataset;
  const item = b.closest('.item'),
    el = b.closest('.folder');
  const { type, id } = item?.dataset || {};
  const record = item && state.productivity[type].find((v) => String(v.id) === id);
  if (act === 'add')
    modal(
      '映射文件夹',
      '<input required name="name" placeholder="盒子名称"><input required name="path" placeholder="电脑上的绝对路径">',
      async (fields) => {
        await post('deskbox/boxes', fields);
        await boxesChanged();
      },
      '添加',
    );
  if (el) {
    const boxId = el.dataset.box;
    const box = state.boxes.find((b) => b.id === boxId);
    const { path, files } = folders.get(boxId);
    const cwd = absolute(box.path, path);
    if (act === 'crumb') await load(el, parts(path).slice(0, depth).join('/'));
    if (act === 'entry') {
      const f = files[index];
      if (directory(f)) await load(el, f.relPath);
      else await post('deskbox/open', { targetPath: absolute(box.path, f.relPath) });
    }
    if (act === 'explorer') await post('deskbox/open', { targetPath: cwd });
    if (act === 'cwd') emit('navigate', { view: 'ai', cwd });
    if (act === 'remove')
      confirmAction('移除映射', '仅移除「' + box.name + '」的映射，磁盘文件保持原样。', async () => {
        await api('deskbox/boxes/' + enc(boxId), 'DELETE');
        await boxesChanged();
      });
    if (act === 'new-file')
      modal(
        '新建文件',
        `<small class="break">${esc(cwd)}</small><input required name="name" placeholder="文件名">
      <textarea name="content" rows="6" placeholder="文件内容"></textarea>`,
        async (fields) => {
          await post('deskbox/new-file', { boxId, subpath: path, ...fields, overwrite: false });
          await load(el, path, fields.name);
        },
        '创建',
      );
  }
  if (act === 'pull') await clipboard('pull');
  if (act === 'copy') await copy(record.text);
  if (act === 'push') await clipboard('push', record.text);
  if (act === 'delete')
    confirmAction('确认删除', '删除这条记录后无法恢复。', () => change(type, undefined, id, true));
  if (act === 'edit') edit(record);
  if (act === 'pin') await change(type, { pinned: !record.pinned }, id);
  if (act === 'done') await change(type, { done: b.checked, completed: b.checked }, id);
  if (act === 'dispatch') await send({ provider, prompt: nameOf(record) });
}
export function deskbox(main, { target } = {}) {
  main.innerHTML = `<div class="tools wrap">
    <button class="primary" data-act="add">${icon('plus')} 添加文件夹</button>
    <a class="action" target="_blank" rel="noopener" href="/desktop.html">${icon('desktop')} 独立桌面</a>
    <a class="action" target="_blank" rel="noopener" href="/island.html">${icon('open')} 独立灵动岛</a>
    </div><div class="grid" id="folders"></div>
    <div class="grid" id="widgets">
    <section class="bento stack"><div class="row"><h2>${icon('clip')} 双向剪贴板</h2>${btn('pull', 'refresh', '从电脑拉取', '', '拉取')}</div>
      <form class="stack" id="push"><textarea name="text" required placeholder="输入要推送的文字…"></textarea><button class="action">推送到电脑剪贴板</button></form>
      <div id="clipboard"></div></section>
    <section class="bento stack"><h2>${icon('todo')} 待办清单</h2>
      <form class="row" id="addTodo"><input name="text" required placeholder="添加待办…"><button aria-label="添加待办" class="primary">${icon('plus')}</button></form><div id="todos"></div></section>
    <section class="bento stack"><div class="row"><h2>${icon('file')} 速记便签</h2>${btn('edit', 'plus', '新建便签')}</div><div id="notes"></div></section></div>`;
  boxesView(target);
  widgets(target);
  main.oninput = (e) => {
    const el = e.target.closest('.folder');
    if (el) renderFiles(el, e.target.value);
  };
  main.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    b.disabled = true;
    try {
      await action(b);
    } catch (err) {
      report(err);
      widgets();
    } finally {
      b.disabled = false;
    }
  };
  main.onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target,
      text = form.elements.text.value;
    if (!text.trim()) return toast('内容不能为空');
    e.submitter.disabled = true;
    try {
      if (form.id === 'push') await clipboard('push', text);
      else await change('todos', { text, title: text });
      form.reset();
    } catch (err) {
      report(err);
    } finally {
      e.submitter.disabled = false;
    }
  };
}
