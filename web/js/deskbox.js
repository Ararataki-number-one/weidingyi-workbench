import {
  $,
  $$,
  state,
  api,
  setToken,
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
// A cookie session can browse, but remote writes need a pairing token.
export async function pairedAction(run) {
  try {
    await run();
  } catch (err) {
    if (err.status !== 403 || state.health.auth?.local) throw err;
    modal('验证远程操作', '<label>配对码<input required type="password" name="token" autocomplete="off"></label>',
      ({ token }) => {
        setToken(token.trim());
        return run();
      }, '验证并继续');
  }
}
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
  if (!area || !area.closest('.desk-hub')) return;
  area.closest('.desk-hub').dispatchEvent(new Event('mappings'));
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
const kindOrder = ['file', 'quickcapture', 'weather', 'todo', 'tags', 'music', 'systemmonitor',
  'search', 'productivity', 'glance', 'custom', 'clipboard'];
const widgetKinds = {
  file: ['folder', '文件夹盒'], folder: ['folder', '文件夹盒'], custom: ['desktop', '自定义小组件'],
  clipboard: ['clip', '剪贴板'], todo: ['todo', '待办'], quickcapture: ['file', '速记便签'],
  note: ['file', '便签'], music: ['play', '音乐'], weather: ['theme', '天气'],
  glance: ['overview', '概览'], systemmonitor: ['cpu', '系统监控'], search: ['search', '搜索'],
  tags: ['pin', '标签'], productivity: ['todo', '效率工具'],
};
const official = [
  ['workbench', 'codex', 'Undef · AI 工作台', '跟进活跃会话，从桌面派发 AI 任务。'],
  ['telemetry', 'pulse', 'Undef · 算力与 7 日 Token', '查看系统负载、实时网速和近七天的用量趋势。'],
];
const engineButton = (cmd, glyph, text, extra = '') =>
  `<button class="action" data-native="${cmd}" ${extra}>${icon(glyph, 16)}${text}</button>`;
const chip = (value, live) => `<span class="hub-chip ${live ? 'is-live' : ''}">${esc(value)}</span>`;
const flag = value => value == null ? '—' : value ? '已开启' : '已关闭';
const join = (...values) => values.filter(v => v != null && v !== '').join(' · ') || '—';
const settingLabels = new Map(Object.entries({
  Expanded: '保持展开', Smart: '智能', Click: '点击折叠', Free: '自由排列', Bar: '胶囊栏',
  Capsule: '胶囊', Mask: '遮盖敏感内容', None: '未开启', Skip: '跳过敏感内容',
  Light: '浅色', Dark: '深色', System: '跟随系统',
  DesktopPinned: '固定桌面层', Dynamic: '动态层级', QuickReveal: '快速呼出',
  Solid: '通透玻璃', Acrylic: '亚克力毛玻璃', Mica: '云母', Square: '直角', Round: '圆角',
}));
const settingLabel = value => settingLabels.get(value) ?? value;

function capabilities(settings) {
  const s = settings;
  const opacity = s.opacity == null ? null : Math.round(s.opacity * (s.opacity <= 1 ? 100 : 1)) + '%';
  return [
    ['theme', '材质与外观', join(settingLabel(s.material), opacity, settingLabel(s.corner), settingLabel(s.layerMode))],
    ['island', '胶囊模式', join(...[s.collapsedStyle, s.capsuleArrangement, s.collapseBehavior].map(settingLabel))],
    ['merge', '自动整理', join(flag(s.autoOrganizeEnabled), s.rulesCount != null ? s.rulesCount + ' 条规则' : null,
      s.autoOrganizeEnabled && s.autoOrganizeDelaySec != null ? s.autoOrganizeDelaySec + ' 秒' : null)],
    ['search', 'Everything 全局搜索', flag(s.searchEverythingEnabled)],
    ['lock', '剪贴板隐私脱敏', join(settingLabel(s.clipboardSensitiveProtectionMode), s.clipboardRecordingEnabled === false ? '未记录' : null)],
  ].map(([glyph, title, value]) => `<div><small>${icon(glyph, 15)}${title}</small><strong>${esc(value)}</strong></div>`).join('');
}

function instance(w, sharedMonitor) {
  const key = String(typeof w.kind === 'number' ? kindOrder[w.kind] : w.kind).toLowerCase().replace(/[_ -]/g, '');
  const [glyph, kind] = Object.hasOwn(widgetKinds, key) ? widgetKinds[key] :
    w.mappedFolderPath ? widgetKinds.folder : ['desktop', w.kind || '小组件'];
  const monitor = typeof w.monitor === 'object' ? w.monitor?.name || w.monitor?.deviceName : w.monitor;
  const path = w.mappedFolderPath;
  const isLive = !w.disabled && w.visible !== false && !w.collapsed;
  const stateText = w.disabled ? '已停用' : w.visible === false ? '已隐藏' : w.collapsed ? '已折叠' : '桌面可见';
  const subParts = [kind, monitor && monitor !== sharedMonitor ? monitor : null].filter(Boolean).join(' · ');
  return `<article class="desk-row ${isLive ? 'is-live-row' : 'is-dim-row'}">
    <span class="hub-glyph">${icon(glyph, 17)}</span>
    <div class="desk-row-main">
      <div class="desk-row-head">
        <b class="ellipsis">${esc(w.name || kind)}</b>
        <span class="desk-state ${isLive ? 'is-live' : ''}">${esc(stateText)}</span>
      </div>
      <small class="ellipsis" title="${esc(path || subParts)}">${esc(path || w.managedFolderName || subParts)}</small>
    </div>
    ${path ? `<div class="desk-row-acts">
      <button type="button" class="ghost-act" data-act="work-here" data-path="${esc(path)}">${icon('codex', 14)}<span>Codex</span></button>
      <button type="button" class="ghost-act" data-act="open-dir" data-path="${esc(path)}">${icon('open', 14)}<span>打开</span></button>
    </div>` : ''}
  </article>`;
}

function packages(list = []) {
  return official.map(([id, glyph, title, description]) => {
    const item = list.find(p => p.id === id || p.id === 'weidingyi.' + id);
    return `<article class="hub-tile official-tile">
      <div class="hub-line"><span class="hub-glyph">${icon(glyph, 23)}</span><div class="grow"><h3>${title}</h3>
      <small>${item?.version ? 'v' + esc(item.version) : 'WinUI 3'}</small></div>
      ${chip(item?.installedOnDesktop ? '已在桌面' : item ? '待导入' : '未检测到安装包', item?.installedOnDesktop)}</div>
      <p>${esc(item?.description || description)}</p>
      ${engineButton('install', 'plus', '一键导入到桌面', `data-widget="${id}" ${!item ? 'disabled' : ''}`)}</article>`;
  }).join('');
}

function historyRows(items = []) {
  return items.map(item => `<div class="row wrap">
    <div class="grow"><b>${esc(item.targetPath)}</b><br><small>${ago(item.createdAt)} · 移动 ${esc(item.movedCount)} 个文件</small></div>
    ${item.undone ? chip('已撤销') : btn('undo', 'back', '一键撤销整理', `data-op="${esc(item.opId)}"`, '一键撤销整理')}</div>`).join('') ||
    '<small>还没有整理记录</small>';
}

function preview(plan) {
  const count = plan.groups.reduce((n, g) => n + g.files.length, 0);
  return `<div class="row wrap"><strong>将移动 ${count} 个文件</strong><small>跳过 ${esc(plan.skippedCount ?? 0)} 项 · 展开分类查看明细</small></div>
    <div class="hub-grid">${plan.groups.map(g => `<details class="hub-tile">
      <summary>${icon('folder', 16)} ${esc(g.category)} <b>${g.files.length}</b></summary>
      <small>${esc(g.targetDir)}</small>
      <div class="move-files">${g.files.map(f => `<div><span>${esc(f.name)} · ${bytes(f.size)}</span>
        <small>${esc(f.from)} → ${esc(f.to)}</small></div>`).join('')}</div></details>`).join('')}</div>
    ${count ? `<button class="primary" data-act="apply">${icon('check')} 执行整理</button>` : '<small>没有需要移动的文件</small>'}`;
}

function setupDesk(root) {
  const find = selector => $(selector, root);
  const path = find('#organize-path'), shortcuts = find('#shortcuts'), result = find('#move-preview');
  let data = {}, plan, scan = 0, revision = 0, moving = false, initialized = false, desktopIcons = { supported: false, visible: null };
  function updateDesktopIconsButton() {
    const button = find('[data-act="toggle-desktop-icons"]');
    if (!button) return;
    button.hidden = desktopIcons.supported === false && desktopIcons.visible === null;
    button.textContent = desktopIcons.visible === false ? '显示系统桌面图标' : '隐藏系统桌面图标';
  }
  async function syncDesktopIcons() {
    try {
      desktopIcons = await api('native/deskbox/desktop-icons');
    } catch {
      desktopIcons = { supported: false, visible: null };
    }
    if (root.isConnected) updateDesktopIconsButton();
  }
  function reset() {
    scan++;
    plan = null;
    result.replaceChildren();
    for (const b of $$('[data-act="scan"],[data-act="deep"]', root)) b.disabled = !path.value;
  }
  path.onchange = shortcuts.onchange = reset;
  function targets() {
    if (!initialized) return;
    const paths = [...new Set([data.desktopPath, ...(data.widgets || []).map(w => w.mappedFolderPath),
      ...state.boxes.filter(b => !b.virtual && b.type !== 'file').map(b => b.path)].filter(Boolean))];
    const old = path.value;
    path.innerHTML = paths.map(p => `<option value="${esc(p)}">${p === data.desktopPath ? '桌面 · ' : ''}${esc(p)}</option>`).join('') ||
      '<option value="">请先添加文件夹映射</option>';
    if (paths.includes(old)) path.value = old;
    if (!old || old !== path.value) reset();
  }
  root.addEventListener('mappings', targets);
  async function reload() {
    const ticket = ++revision;
    const message = find('#desk-info');
    try {
      const value = await api('native/deskbox/state');
      if (ticket !== revision || !root.isConnected) return;
      data = value;
      initialized = true;
      const { settings = {}, widgets = [] } = data;
      message.textContent = data.installed === false ? '主机尚未安装 DeskBox，仍可使用在线文件夹和跨端工具。' : '';
      const version = settings.lastRunVersion;
      find('#desk-version').textContent = version ? 'v' + String(version).replace(/^v/i, '') : '';
      find('#desk-caps').innerHTML = capabilities(settings);
      const monitors = [...new Set(widgets.map(w => typeof w.monitor === 'object' ? w.monitor?.name || w.monitor?.deviceName : w.monitor).filter(Boolean))];
      const sharedMonitor = monitors.length === 1 ? monitors[0] : null;
      const monBadge = find('#desk-monitor');
      if (monBadge) monBadge.textContent = sharedMonitor ? `显示器 ${sharedMonitor}` : '';
      const sorted = [...widgets].sort((a, b) => Number(Boolean(b.mappedFolderPath)) - Number(Boolean(a.mappedFolderPath)));
      find('#instances').innerHTML = sorted.map(w => instance(w, sharedMonitor)).join('') || '<small>暂无桌面盒子或小组件</small>';
      find('#instance-count').textContent = widgets.length;
      find('#desk-packages').innerHTML = packages(data.packagedWidgets);
      find('#move-history').innerHTML = historyRows(data.organizeHistory);
      targets();
      syncDesktopIcons();
    } catch {
      if (ticket !== revision || !root.isConnected) return;
      message.textContent = '暂时无法同步 DeskBox，在线文件夹和跨端工具仍可用。';
      if (!initialized) {
        initialized = true;
        targets();
      }
      if (!data.settings) {
        find('#instances').textContent = '等待主机返回桌面实例';
        find('#move-history').textContent = '整理记录暂不可用';
      }
    }
  }
  async function move(type, payload) {
    if (moving || !root.isConnected) return;
    moving = true;
    const workshop = find('#organizer');
    workshop.inert = true;
    try {
      const response = await api('native/deskbox/organize/' + type, 'POST', payload, { explicit: true });
      reset();
      const conflicts = response.conflicts || [];
      result.innerHTML = `<strong>${type === 'apply' ? '已移动 ' + esc(response.movedCount) : '已恢复 ' + esc(response.restoredCount)} 个文件</strong>
        ${conflicts.length ? `<details class="bad"><summary>${conflicts.length} 项冲突</summary>
        ${conflicts.map(v => `<p>${esc(typeof v === 'string' ? v : join(v.from, v.to, v.reason || v.error))}</p>`).join('')}</details>` : ''}`;
      refreshFiles();
      await reload();
    } finally {
      moving = false;
      workshop.inert = false;
    }
  }
  async function run(b) {
    const { act, op } = b.dataset;
    const targetPath = path.value, includeShortcuts = shortcuts.checked;
    if (act === 'refresh-desk') return reload();
    if (act === 'toggle-desktop-icons') {
      const next = desktopIcons.visible === false;
      await pairedAction(async () => {
        desktopIcons = await api('native/deskbox/desktop-icons', 'POST', { visible: next }, { explicit: true });
      });
      updateDesktopIconsButton();
      toast(desktopIcons.visible ? '已显示 Windows 原生桌面图标' : '已隐藏 Windows 原生桌面图标');
      return;
    }
    if (act === 'style-preset') {
      const preset = b.dataset.preset;
      const label = preset === 'translucent-glass' ? '通透玻璃分区风格' : '默认 Mica 风格';
      await pairedAction(async () => {
        if (window.__TAURI_INTERNALS__) {
          const bridge = await import('./native-bridge.js');
          const before = await bridge.desktopStatus().catch(() => ({ boxes: false }));
          if (before.boxes) await bridge.invoke('set_deskbox_running', { enabled: false });
          try {
            await api('native/deskbox/preset', 'POST', { preset }, { explicit: true });
          } finally {
            if (before.boxes) await bridge.invoke('set_deskbox_running', { enabled: true });
          }
          toast('已切换为' + label + '并重载桌面盒');
        } else {
          await api('native/deskbox/preset', 'POST', { preset }, { explicit: true });
          toast('已保存' + label + '（桌面引擎重载后生效）');
        }
      });
      return reload();
    }
    if (act === 'work-here') return emit('navigate', { view: 'ai', cwd: b.dataset.path });
    if (act === 'open-dir') {
      const path = b.dataset.path;
      try {
        return await post('deskbox/open', { targetPath: path });
      } catch (err) {
        if (err.status !== 403 || !err.message.includes('inside a mapped folder')) throw err;
        return confirmAction('添加在线映射并打开目录',
          `「${path}」只在原生桌面上完成了映射。添加在线映射后，配对设备也能浏览目录和新建文件。确认继续？`,
          async () => {
            await post('deskbox/boxes', { path });
            await boxesChanged();
            await post('deskbox/open', { targetPath: path });
          });
      }
    }
    if (act === 'deep') return emit('navigate', { view: 'ai', cwd: targetPath,
      draft: `请只读扫描「${targetPath}」顶层文件，${includeShortcuts ? '包含' : '排除'}快捷方式，跳过隐藏项、系统文件和项目目录。按用途与项目分类，列出原路径、建议目标、命名冲突和回滚步骤。先给我预览，等我确认后再移动，不删除或覆盖文件。` });
    if (act === 'scan') {
      reset();
      b.disabled = true;
      const id = scan;
      result.textContent = '正在扫描文件…';
      try {
        const value = await post('native/deskbox/organize/plan', { targetPath, includeShortcuts });
        if (id !== scan || !root.isConnected) return;
        result.innerHTML = preview(value);
        plan = value;
      } catch (error) {
        if (id === scan) result.textContent = '扫描失败 · ' + error.message;
      }
      return;
    }
    if (act === 'apply' && plan) {
      const selected = plan;
      const moves = plan.groups.flatMap(g => g.files.map(({ from, to }) => ({ from, to })));
      return confirmAction('执行整理', `将按预览在「${plan.targetPath}」移动 ${moves.length} 个文件，确认继续？`, () => {
        if (selected !== plan) throw new Error('目录或计划已变更，请重新扫描');
        return pairedAction(() => move('apply', { targetPath: selected.targetPath, moves }));
      });
    }
    if (act === 'undo') return confirmAction('撤销整理', '将这次移动的文件恢复到原位置？',
      () => pairedAction(() => move('undo', { opId: op })));
    return action(b);
  }
  reset();
  reload();
  if (window.__TAURI_INTERNALS__) {
    import('./native-bridge.js').then(m => m.bindEngine(root, 'deskbox', reload)).catch(report);
    window.addEventListener('focus', reload);
  }
  return { run, dispose: () => window.removeEventListener('focus', reload) };
}

export function deskbox(main, { target } = {}) {
  main.innerHTML = `<div class="engine-hub desk-hub">
    <section class="hub-panel hub-hero hub-hero-slim">
      <div class="row wrap"><div class="hub-line"><span class="hub-mark">${icon('desktop', 22)}</span>
      <div><div class="hub-line wrap"><h2>DeskBox 原生引擎 <small id="desk-version"></small></h2>
        <span class="desk-mode-badge" role="status" data-engine-status>${window.__TAURI_INTERNALS__ ? '检测中…' : '远程只读视图'}</span></div>
        <div class="desk-keys-inline">${[['Alt+D','全局搜索'],['Alt+V','剪贴板'],['Space','快览'],['F7','唤起']]
        .map(([key, title]) => `<span><kbd>${key}</kbd>${title}</span>`).join('')}</div></div></div>
      <div class="tools wrap">
        ${engineButton('visibility', 'screen', '显隐盒子')}
        ${engineButton('folder', 'plus', '新建盒')}
        ${engineButton('settings', 'settings', '引擎设置')}
        <button data-native="power" class="primary">启动引擎</button>
        ${btn('refresh-desk', 'refresh', '同步桌面状态', '', '同步')}
      </div></div>
      <small id="desk-info" role="status"></small>
    </section>
    <section class="hub-panel">
      <div class="row wrap"><div class="hub-line"><h2>桌面盒子与外观</h2><span class="hub-chip" id="instance-count"></span><small id="desk-monitor"></small></div>
        <div class="tools wrap">
          <button class="action" data-act="style-preset" data-preset="translucent-glass">${icon('theme', 14)}通透分区预设</button>
          <button class="action" data-act="style-preset" data-preset="default-mica">默认 Mica</button>
          <button class="action" data-act="toggle-desktop-icons" hidden>隐藏系统桌面图标</button>
          ${engineButton('settings', 'settings', '细调')}
        </div></div>
      <div id="desk-caps"></div><div class="desk-list" id="instances">正在同步桌面实例…</div>
    </section>
    <section class="hub-panel"><h2>${icon('overview')} Undef 官方 WinUI 3 小组件工坊</h2>
      <div class="hub-grid duo" id="desk-packages">${packages()}</div>
      <small>在桌面端导入后，到格子工坊选择「放到桌面」，并在「组件设置 → 权限与安全」开启「局域网与本地服务」。</small></section>
    <section class="hub-panel" id="organizer">
      <div class="row wrap"><h2>${icon('spark', 21)} AI 智能桌面整理</h2><small>先预览再移动，可从记录撤销</small></div>
      <div class="hub-line wrap"><select class="grow" id="organize-path" aria-label="整理目标目录"></select>
        <label><input type="checkbox" id="shortcuts">包含快捷方式</label></div>
      <div class="tools wrap"><button class="primary" data-act="scan">${icon('search')} 智能扫描分类预览</button>
        ${btn('deep', 'codex', '交给 Codex 深度整理', '', '交给 Codex 深度整理')}</div>
      <div id="move-preview" role="status"></div>
      <h3>${icon('timer')} 最近整理记录</h3><div id="move-history">读取中…</div>
    </section>
    <div class="row wrap"><h2>在线文件夹</h2>
    <button class="primary" data-act="add">${icon('plus')} 添加文件夹映射</button></div>
    <div class="grid" id="folders"></div>
    <h2>跨端工作台</h2><div class="hub-grid" id="widgets">
    <section class="bento stack"><div class="row"><h2>${icon('clip')} 跨端剪贴板</h2>${btn('pull', 'refresh', '从电脑拉取', '', '拉取')}</div>
      <form class="stack" id="push"><textarea name="text" required placeholder="输入要推送的文字…"></textarea><button class="action">推送到电脑剪贴板</button></form>
      <div id="clipboard"></div></section>
    <section class="bento stack"><h2>${icon('todo')} 待办清单</h2>
      <form class="row" id="addTodo"><input name="text" required placeholder="添加待办…"><button aria-label="添加待办" class="primary">${icon('plus')}</button></form><div id="todos"></div></section>
    <section class="bento stack"><div class="row"><h2>${icon('file')} 速记便签</h2>${btn('edit', 'plus', '新建便签')}</div><div id="notes"></div></section></div></div>`;
  const desk = setupDesk(main.firstElementChild);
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
      await desk.run(b);
    } catch (err) {
      report(err);
      widgets();
    } finally {
      b.disabled = ['scan', 'deep'].includes(b.dataset.act) && !$('#organize-path')?.value;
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
  return desk.dispose;
}
