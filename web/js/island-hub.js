import { $, $$, state, api, esc, icon, btn, speed, toast, report, emit, ago } from './api.js';
import { pairedAction } from './deskbox.js';

const positions = {
  top_left: '顶部左', top_center: '顶部中', top_right: '顶部右',
  left_center: '左侧', right_center: '右侧',
  bottom_left: '底部左', bottom_center: '底部中', bottom_right: '底部右',
  taskbar_left: '任务栏左', taskbar_right: '任务栏右',
};
const behaviors = {
  expand_on_hover: '悬停展开', auto_hide_dock: '自动隐藏停靠区',
  keep_visible_during_activity: '有活动时保持可见', fullscreen_hide: '全屏时隐藏',
  maximized_hide: '窗口最大化时隐藏', screenshot_hide: '截图时隐藏',
};
const preferences = text => `<button class="action" data-native="preferences">${icon('open', 15)}${text}</button>`;
const isOfficial = p => ['weidingyi-island', 'undef-island', 'undef-peripherals', 'undef-video-lyrics'].includes(p.id) || (p.bundled && /^Undef/i.test(p.name));
const tagList = p => Array.isArray(p.tags) ? p.tags : String(p.tags || '').split(/[, ]+/).filter(Boolean);
const tags = values => values.map(tag => `<span class="hub-chip">${esc(tag)}</span>`).join('');
const toggle = (key, checked, label, plugin = '') =>
  `<input role="switch" type="checkbox" data-key="${key}" aria-label="${esc(label)}" ${checked ? 'checked' : ''}
    ${plugin ? `data-plugin="${esc(plugin)}"` : ''}>`;

export function paintIsland() {
  const island = $('#hub-capsule');
  if (!island) return;
  const ai = state.summary.ai || {};
  const network = state.metrics.network || state.summary.network || {};
  $('[data-active]', island).textContent = ai.active ?? state.sessions.filter(s => s.status === 'running').length;
  $('[data-download]', island).textContent = '↓ ' + speed(network.rxBps);
  $('[data-upload]', island).textContent = '↑ ' + speed(network.txBps);
  island.classList.toggle('offline', state.connected === false);
}

function pluginCard(p, config) {
  const official = isOfficial(p);
  const peripherals = p.id === 'undef-peripherals';
  const videoLyrics = p.id === 'undef-video-lyrics';
  const name = peripherals ? 'Undef · 外设电量增强' : videoLyrics ? 'Undef · 视频歌词' : official ? 'Undef · AI 指挥岛' : p.name || p.id;
  const enabled = config ? config.plugins?.[p.id]?.enabled ?? p.enabled ?? true : null;
  const version = p.version || (official ? '0.5.6' : '');
  const chipList = peripherals ? ['漫步者 HECATE', '迈从 MCHOSE', '2.4G HID', '蓝牙 5.0']
    : videoLyrics ? ['Edge/Chrome 扩展', '现场拼音锁句', '原片 CC 字幕', '听歌识曲']
    : official ? ['双页卡片', '一键停任务', '剪贴板发 AI', '任务完成液态弹窗'] : tagList(p);
  return `<article class="hub-tile ${official ? 'official-tile' : ''}">
    <div class="hub-line"><span class="hub-glyph">${icon(peripherals ? 'pulse' : videoLyrics ? 'play' : official ? 'spark' : 'overview', 21)}</span>
      <div class="grow"><h3>${esc(name)}</h3><small>${[version && 'v' + version, p.author, p.bundled && '内置'].filter(Boolean).map(esc).join(' · ')}</small></div>
      ${config ? toggle('plugins', enabled, name, p.id) : ''}</div>
    ${p.description ? `<p>${esc(p.description)}</p>` : ''}
    <div class="tools wrap">${tags(chipList)}</div>
    ${config ? '' : p.installed ? '<span class="is-live hub-chip">已安装</span>' : preferences('在原生商店安装')}</article>`;
}

function select(key, label, choices, value) {
  if (!Object.hasOwn(choices, value)) choices[value] = value;
  return `<label>${label}<select data-key="${key}" title="${esc(value)}">
    ${Object.entries(choices).map(([id, text]) => `<option value="${esc(id)}" ${value === id ? 'selected' : ''}>${esc(text)}</option>`).join('')}
  </select></label>`;
}
function range(key, label, value, min, max, step = 1, unit = '%') {
  return `<label class="hub-range"><span>${label}</span>
    <input data-key="${key}" type="range" min="${min}" max="${max}" step="${step}" value="${esc(value)}">
    <output data-unit="${unit}">${esc(value)}${unit}</output></label>`;
}
function controls(config, plugins) {
  const c = config;
  const themes = { auto: '跟随系统', builtin: '内置主题' };
  for (const p of plugins) {
    if (/主题|theme/i.test([p.id, p.name, p.kind, ...tagList(p)].join(' ')))
      themes['plugin:' + p.id] = p.name || p.id;
  }
  const monitors = { primary: '主显示器', cursor: '跟随光标', foreground: '跟随前台窗口' };
  if (c.monitor_policy?.startsWith('monitor:')) monitors[c.monitor_policy] = '指定显示器 · ' + c.monitor_policy;
  return `<div class="hub-grid duo">
    <section class="hub-panel"><h2>${icon('screen')} 停靠与外观</h2>
      <div class="dock-screen" role="group" aria-label="停靠位置">
        ${Object.entries(positions).map(([key, name]) => `<button data-dock="${key}" aria-pressed="${key === c.dock_position}">${name}</button>`).join('')}
        <span>${icon('island', 34)}</span>
      </div>
      <p id="taskbar-hint" class="hub-note" ${/^taskbar_/.test(c.dock_position) && c.scale_percent > 125 ? '' : 'hidden'}>提示：Windows 11 任务栏高 48 DIP，嵌入任务栏内部请将胶囊缩放设为 100% 或 125%。</p>
      <div class="hub-fields">
        ${select('monitor_policy', '多屏策略', monitors, c.monitor_policy)}
        ${range('scale_percent', '胶囊缩放', c.scale_percent, 75, 150, 25)}
        ${select('theme', '主题', themes, c.theme)}
        ${select('reduced_motion', '减少动效', { system: '跟随系统', always: '始终减少', never: '完整动效' }, c.reduced_motion)}
      </div>
    </section>
    <section class="hub-panel"><h2>${icon('merge')} 智能避让与交互</h2>
      <div class="hub-fields">
      ${Object.entries(behaviors).map(([key, label]) => `<label>${label}${toggle(key, c[key], label)}</label>
        ${key === 'auto_hide_dock' ? range('auto_hide_delay_seconds', '隐藏延时', c.auto_hide_delay_seconds, 0, 10, 1, ' 秒') : ''}`).join('')}
      </div>
      <h2>${icon('pulse')} 提醒音</h2>
      <div class="hub-fields"><label>播放提醒音${toggle('enabled', c.alert_sound?.enabled, '播放提醒音')}</label>
      ${range('volume', '提醒音量', c.alert_sound?.volume ?? 80, 0, 100)}</div>
    </section></div>
    <section class="hub-panel"><div class="row wrap"><h2>已装插件 <span class="hub-chip">${plugins.length}</span></h2>
      <small>开关更改后自动保存</small></div>
      <div class="hub-grid">${plugins.map(p => pluginCard(p, c)).join('') || '<small>还没有已安装的插件</small>'}</div>
    </section>`;
}

function reflect(root, key, value) {
  if (key === 'dock_position') {
    for (const b of $$('[data-dock]', root)) b.setAttribute('aria-pressed', String(b.dataset.dock === value));
    $('#dock-label', root).textContent = positions[value] || value;
  }
  if (key === 'scale_percent') {
    $('#scale-label', root).textContent = value + '%';
    $('#hub-capsule', root).style.setProperty('--scale', Math.min(150, Math.max(75, value)) / 100);
  }
  if (key === 'dock_position' || key === 'scale_percent') {
    const dock = $('[data-dock][aria-pressed="true"]', root)?.dataset.dock || '';
    const scale = Number($('[data-key="scale_percent"]', root)?.value || 100);
    const hint = $('#taskbar-hint', root);
    if (hint) hint.hidden = !(/^taskbar_/.test(dock) && scale > 125);
  }
  if (key === 'reduced_motion') root.dataset.motion = value;
  if (key === 'auto_hide_dock' || key === 'enabled') {
    const linked = key === 'enabled' ? 'volume' : 'auto_hide_delay_seconds';
    $(`[data-key="${linked}"]`, root).disabled = !value;
  }
}

// Serialize partial writes across route changes. Each control keeps its own
// acknowledged value so a failed request cannot revert unrelated edits.
let writes = Promise.resolve();
function wireConfig(root, config) {
  const status = $('#island-save', root);
  const saved = new Map(), latest = new Map(), timers = new Map();
  const fieldId = field => field.dataset.plugin ? 'plugin:' + field.dataset.plugin : field.dataset.key || 'dock_position';
  const read = field => field.type === 'checkbox' ? field.checked :
    field.type === 'range' ? field.valueAsNumber : field.value;
  function display(field, value) {
    const key = field.dataset.key || 'dock_position';
    if (field.type === 'checkbox') field.checked = value;
    else if (field.dataset.key) field.value = value;
    if (field.type === 'range') {
      const out = field.nextElementSibling;
      out.textContent = value + out.dataset.unit;
    }
    if (field.tagName === 'SELECT') field.title = value;
    reflect(root, key, value);
  }
  for (const field of $$('[data-key]', root)) {
    const value = field.dataset.key === 'scale_percent' ? config.scale_percent : read(field);
    saved.set(fieldId(field), value);
    display(field, value);
  }
  saved.set('dock_position', config.dock_position);
  reflect(root, 'dock_position', config.dock_position);

  function save(field, value) {
    const key = field.dataset.key || 'dock_position';
    const id = fieldId(field);
    display(field, value);
    if (value === (latest.get(id)?.value ?? saved.get(id))) return;
    const request = { value };
    latest.set(id, request);
    status.textContent = '保存中…';
    const patch = key === 'plugins' ? { plugins: { [field.dataset.plugin]: { enabled: value } } } :
      ['volume', 'enabled'].includes(key) ? { alert_sound: { [key]: value } } : { [key]: value };
    writes = writes.then(async () => {
      if (latest.get(id) !== request) return;
      try {
        await api('native/island/config', 'PATCH', patch);
        saved.set(id, value);
        status.textContent = '已保存 · 即时生效';
      } catch (err) {
        if (latest.get(id) === request) display(field, saved.get(id));
        status.textContent = '保存失败 · 已恢复原值';
        report(err);
      } finally {
        if (latest.get(id) === request) latest.delete(id);
        if (latest.size) status.textContent = '保存中…';
      }
    });
  }
  root.onclick = e => {
    const field = e.target.closest('[data-dock]');
    if (field) save(field, field.dataset.dock);
  };
  root.oninput = ({ target }) => {
    if (target.type !== 'range') return;
    const value = read(target);
    display(target, value);
    clearTimeout(timers.get(target));
    timers.set(target, setTimeout(() => {
      timers.delete(target);
      if (target.isConnected) save(target, value);
    }, 180));
  };
  root.onchange = ({ target }) => {
    clearTimeout(timers.get(target));
    timers.delete(target);
    if (target.dataset.key) save(target, read(target));
  };
}

export function islandHub(main) {
  const desktop = !!window.__TAURI_INTERNALS__;
  main.innerHTML = `<div class="engine-hub island-hub">
    <section class="hub-panel hub-hero">
      <div class="row wrap"><div class="hub-line"><span class="hub-mark">${icon('island', 30)}</span>
        <div><small>NodeLane Island</small><div class="hub-line wrap"><h2>灵动岛</h2>
        <span class="hub-chip" role="status" data-engine-status>${desktop ? '检测中…' : '浏览器远程模式'}</span></div></div></div>
        <button class="primary" data-native="power">启动灵动岛</button></div>
      <div class="island-stage">
        <div id="hub-capsule"><i class="hub-orb"></i><b>AI 活跃 <span data-active></span></b>
          <div><span data-download></span><span data-upload></span></div></div>
        <div class="stage-meta"><span id="dock-label">实时预览</span><span id="scale-label"></span></div>
      </div>
      <div class="hub-line wrap">${preferences('打开官方插件商店与偏好设置')}
        <button id="send-clip" class="action" title="将主机剪贴板文字发送给 Codex">${icon('codex')} 剪贴板发给 Codex</button>
        <button id="rec-video-lyrics" class="action" title="立即通过系统内录识别当前视频歌曲并同步歌词">${icon('play')} 视频听歌识曲</button>
        ${desktop ? `<button id="open-ext-dir" class="action" title="打开 Edge/Chrome 浏览器视频歌词扩展目录">${icon('open')} 浏览器歌词扩展</button>` : '<small>启停与安装插件请使用桌面端</small>'}</div>
    </section>
    <div class="row wrap"><h2>外观与行为</h2><div class="tools"><small id="island-save" role="status">读取配置中…</small>
      ${btn('sync-config', 'refresh', '同步配置')}</div></div>
    <div id="island-console"></div>
    <section class="hub-panel">
      <div class="row wrap"><h2>${icon('overview')} NodeLane 官方插件商店</h2>
      ${btn('sync-store', 'refresh', '刷新商店', '', '刷新')}</div>
      <input type="search" id="store-query" aria-label="搜索插件" placeholder="搜索名称、作者、简介或标签…">
      <small id="store-status" role="status"></small><div class="hub-grid" id="store-items"></div>
    </section></div>`;
  const root = main.firstElementChild;
  const find = selector => $(selector, root);
  const panel = find('#island-console'), status = find('#island-save');
  const search = find('#store-query'), store = find('#store-status');
  const sync = find('[data-act="sync-config"]'), refresh = find('[data-act="sync-store"]');
  let installed, catalog;
  paintIsland();

  function renderStore() {
    if (!catalog) return;
    const q = search.value.trim().toLowerCase();
    const matches = catalog.filter(p => [p.name, p.id, p.author, p.description, ...tagList(p)].join(' ').toLowerCase().includes(q));
    find('#store-items').innerHTML = matches.map(p => pluginCard({ ...p, installed: installed?.has(p.id) })).join('') ||
      '<small>没有匹配的插件</small>';
  }
  async function fetchStore(force = false) {
    refresh.disabled = true;
    store.textContent = '正在加载商店…';
    try {
      const response = await api('native/island/store' + (force ? '?force=1' : ''));
      catalog = response.items || [];
      store.textContent = response.error ? '商店同步失败 · ' + response.error :
        catalog.length + ' 款插件' + (response.fetchedAt ? ' · ' + ago(response.fetchedAt) + '更新' : '');
      renderStore();
    } catch {
      store.textContent = '暂时无法连接插件商店，请稍后刷新。';
    } finally {
      refresh.disabled = false;
    }
  }
  async function load() {
    if (sync.disabled) return;
    sync.disabled = panel.inert = true;
    status.textContent = '读取配置中…';
    try {
      await writes;
      const data = await api('native/island/state');
      if (!root.isConnected) return;
      const map = new Map();
      for (const p of data.bundledPlugins || []) map.set(p.id, { ...p, bundled: true });
      for (const p of data.installedPlugins || []) map.set(p.id, { ...map.get(p.id), ...p });
      installed = map;
      renderStore();
      const plugins = [...map.values()].sort((a, b) => Number(isOfficial(b)) - Number(isOfficial(a)));
      if (!data.config) throw new Error();
      panel.innerHTML = controls(data.config, plugins);
      wireConfig(root, data.config);
      panel.inert = data.available === false;
      status.textContent = panel.inert ? '主机未检测到灵动岛 · 只读预览' : '更改自动保存 · 即时生效';
    } catch {
      status.textContent = '配置暂不可用，请重新同步';
      panel.inert = true;
    } finally {
      sync.disabled = false;
    }
  }
  find('#send-clip').onclick = async ({ currentTarget: button }) => {
    button.disabled = true;
    try {
      await pairedAction(async () => {
        const result = await api('ai/send-clipboard', 'POST', { provider: 'codex' }, { explicit: true });
        emit('sent', result || {});
        toast('已将主机剪贴板发给 Codex');
      });
    } catch (err) {
      report(err);
    } finally {
      button.disabled = false;
    }
  };
  find('#rec-video-lyrics').onclick = async ({ currentTarget: button }) => {
    button.disabled = true;
    toast('正在系统内录 4.5 秒识曲…');
    try {
      const result = await api('media/video-lyrics/recognize', 'POST', {});
      if (result?.track?.title) {
        toast(`已识别：${result.track.title}${result.track.artist ? ' - ' + result.track.artist : ''}`);
      } else if (result?.mode === 'asr') {
        toast(result.currentLine ? `实时听写：${result.currentLine}` : '已进入现场实时听写模式（SenseVoice）');
      } else {
        toast(result?.error || '未识别到歌曲，可开启 Win11 实时字幕');
      }
    } catch (err) {
      report(err);
    } finally {
      button.disabled = false;
    }
  };
  const openExtBtn = find('#open-ext-dir');
  if (openExtBtn) {
    openExtBtn.onclick = async () => {
      try {
        const res = await api('media/video-lyrics/open-extension', 'POST', {});
        toast('已打开扩展目录：在 edge://extensions 开启开发者模式并加载此文件夹');
      } catch (err) {
        report(err);
      }
    };
  }
  sync.onclick = load;
  search.oninput = renderStore;
  refresh.onclick = () => fetchStore(true);
  if (desktop) {
    import('./native-bridge.js').then(m => m.bindEngine(root, 'island', load)).catch(report);
    window.addEventListener('focus', load);
  }
  load();
  fetchStore();
  return () => window.removeEventListener('focus', load);
}
