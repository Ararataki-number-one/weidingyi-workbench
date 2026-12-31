import {
  $,
  $$,
  state,
  icon,
  esc,
  pct,
  speed,
  chart,
  copy,
  clipboard,
  send,
  api,
  refreshProductivity,
} from './api.js';
import {
  invoke,
  listen,
  fail,
  subscribe,
  saveNative,
} from './native-bridge.js';

const labels = {
  ai: 'AI 动态',
  net: '实时网速',
  sys: '硬件负载',
  timer: '专注计时',
  clip: '跨端剪贴板',
};
const requested = new URLSearchParams(location.search).get('pill');
const pill = Object.hasOwn(labels, requested) ? requested : null;
const main = $('main');
main.innerHTML = '<header></header><section hidden></section>';
const header = $('header'),
  panel = $('section');
let opened,
  drag,
  moving,
  detached = '',
  clips = [];
const timerKey = 'weidingyi.focus';
let timer = JSON.parse(localStorage.getItem(timerKey) || 'null') || {
  left: 1500,
};
const left = () =>
  timer.end
    ? Math.max(0, Math.ceil((timer.end - Date.now()) / 1000))
    : timer.left;
const clock = () =>
  [Math.floor(left() / 60), left() % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
function paint() {
  const {
    ai = {},
    clipboard: clip = {},
    network = {},
    cpu = {},
    memory = {},
  } = state.summary;
  const pair = (a, b) =>
    '<span>' + esc(a) + '</span><small>' + esc(b) + '</small>';
  const values = {
    ai: pair('C ' + (ai.codex ?? '—'), 'AG ' + (ai.antigravity ?? '—')),
    net: pair('↑ ' + speed(network.txBps), '↓ ' + speed(network.rxBps)),
    sys: pair('CPU ' + pct(cpu.percent), 'RAM ' + pct(memory.percent)),
    timer: clock(),
    clip: String(clip.count ?? state.productivity.clipboard.length),
  };
  for (const b of $$('[data-id]')) {
    $('b', b).innerHTML = values[b.dataset.id];
    b.classList.toggle('live', b.dataset.id === 'ai' && ai.active > 0);
  }
  if (!opened) return;
  if ($('#plot')) $('#plot').innerHTML = chart(opened === 'net');
  if ($('#reading')) $('#reading').innerHTML = values[opened];
  if ($('#clock')) {
    $('#clock').textContent = clock();
    $('#play').textContent = left() && timer.end ? '暂停' : '开始';
  }
  if ($('#preview')) $('#preview').textContent = ai.preview || '发起新任务';
  if ($('#snippet')) $('#snippet').textContent = clip.preview || '暂无记录';
}
function strip() {
  const ids = pill
    ? [pill]
    : Object.keys(labels).filter((k) => !state.desktop.nativeDetached?.[k]);
  if (header.children.length && detached === ids.join()) return;
  detached = ids.join();
  header.innerHTML =
    ids
      .map(
        (k) =>
          `<button data-id="${k}" title="${labels[k]} · 点击展开，向下拖出">${icon(k === 'ai' ? 'spark' : k === 'sys' ? 'cpu' : k, 16)}<b></b></button>`,
      )
      .join('') || '<button id="home">未定义 · 打开工作台</button>';
  if (pill)
    header.insertAdjacentHTML(
      'beforeend',
      '<button title="融合回岛" id="fuse">' + icon('merge') + '</button>',
    );
  paint();
}
async function expand(id) {
  opened = id;
  const [width, height] = id
    ? pill
      ? [390, 360]
      : [500, 380]
    : pill
      ? [220, 78]
      : [500, 56];
  await invoke('island_set_bounds', { width, height });
  panel.hidden = !id;
  if (!id) {
    panel.replaceChildren();
    return;
  }
  const content = {
    ai: '<p id="preview"></p><form><select name="provider"><option value="codex">Codex</option><option value="antigravity">Antigravity</option></select><textarea required name="prompt" placeholder="输入消息或分派任务…"></textarea><button class="primary">发送</button></form>',
    sys: '<div id="reading"></div><div id="plot"></div>',
    net: '<div id="reading"></div><div id="plot"></div>',
    timer:
      '<strong id="clock"></strong><div class="row"><button class="primary" id="play"></button><button id="reset">重置</button></div>',
    clip: '<p id="snippet"></p><button id="pull">从电脑拉取</button><div id="clips"></div>',
  };
  panel.innerHTML = `<div class="row"><h2>${labels[id]}</h2><button id="close" title="收起">${icon('x')}</button></div><article>${content[id]}</article><button id="home">打开主工作台 ${icon('open', 15)}</button>`;
  paint();
  if (id === 'clip') await showClips();
  if (id === 'ai')
    $('form').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.currentTarget;
      const b = $('button', f);
      b.disabled = true;
      try {
        await send(Object.fromEntries(new FormData(f)));
        f.elements.prompt.value = '';
      } catch (err) {
        fail(err);
      } finally {
        b.disabled = false;
      }
    };
}
async function showClips() {
  await refreshProductivity();
  clips = state.productivity.clipboard;
  if ($('#clips'))
    $('#clips').innerHTML = clips
      .map(
        (c, i) =>
          `<button data-copy="${i}">${icon('copy', 14)} ${esc(c.text)}</button>`,
      )
      .join('');
}
const savePosition = (value) =>
  saveNative({ nativeDetached: { [pill]: value } });
async function fuse() {
  await savePosition(null);
  await invoke('fuse_island_pill', { pillId: pill });
}
header.onpointerdown = (e) => {
  const b = e.target.closest('[data-id]');
  if (!b || e.button !== 0) return;
  header.setPointerCapture(e.pointerId);
  drag = { id: b.dataset.id, x: e.clientX, y: e.clientY };
};
function move(d) {
  return invoke('move_pill_window', { offsetX: d.x, offsetY: d.y });
}
header.onpointermove = (e) => {
  if (!drag || !pill || opened || moving) return;
  if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5)
    return;
  drag.moved = true;
  moving = move(drag)
    .catch(fail)
    .finally(() => (moving = null));
};
header.onpointercancel = () => {
  drag = null;
  window.__TAURI__.event.emitTo('island', 'island:magnetic', false);
};
header.onpointerup = async (e) => {
  const d = drag;
  drag = null;
  if (!d) return;
  try {
    if (d.moved) {
      await moving;
      const { x, y, near } = await move(d);
      if (near) await fuse();
      else await savePosition({ x, y });
    } else if (!pill && e.clientY - d.y > 60) {
      const pos = await invoke('detach_island_pill', {
        pillId: d.id,
        screenX: e.screenX,
        screenY: e.screenY,
      });
      if (opened) await expand(null);
      try {
        await saveNative({ nativeDetached: { [d.id]: pos } });
      } catch (err) {
        await invoke('fuse_island_pill', { pillId: d.id });
        throw err;
      }
    } else await expand(opened === d.id ? null : d.id);
  } catch (err) {
    fail(err);
  }
};
main.onclick = async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  try {
    if (b.dataset.id && e.detail === 0)
      await expand(opened === b.dataset.id ? null : b.dataset.id);
    if (b.id === 'home')
      await invoke('open_main_route', {
        route: opened === 'ai' ? '#ai' : '#overview',
      });
    if (b.id === 'close') await expand(null);
    if (b.id === 'fuse') await fuse();
    if (b.id === 'pull') {
      await clipboard('pull');
      await showClips();
    }
    if (b.dataset.copy) await copy(clips[b.dataset.copy].text);
    if (['play', 'reset'].includes(b.id)) {
      timer =
        b.id === 'reset'
          ? { left: 1500 }
          : timer.end && left()
            ? { left: left() }
            : { end: Date.now() + (left() || 1500) * 1000 };
      localStorage.setItem(timerKey, JSON.stringify(timer));
      paint();
    }
  } catch (err) {
    fail(err);
  }
};
function update(name, data) {
  if (name === 'layout') strip();
  if (name === 'metrics') {
    const { cpu, memory, network } = data;
    state.samples.push({
      cpu: +cpu.percent || 0,
      ram: +memory.percent || 0,
      rx: +network.rxBps || 0,
      tx: +network.txBps || 0,
    });
    if (state.samples.length > 30) state.samples.shift();
  }
  if (['metrics', 'island_update'].includes(name))
    Object.assign(state.summary, data);
  if (name === 'clipboard_update' && opened === 'clip') showClips().catch(fail);
  paint();
}
if (window.__TAURI_INTERNALS__) {
  window.addEventListener('storage', (e) => {
    if (e.key === timerKey && e.newValue) {
      timer = JSON.parse(e.newValue);
      paint();
    }
  });
  subscribe(update);
  api('overview')
    .then((v) => update('island_update', v))
    .catch(fail);
  listen('island:magnetic', (v) => main.classList.toggle('magnetic', v));
  document.onkeydown = (e) => {
    if (e.key === 'Escape') expand(null).catch(fail);
  };
  setInterval(paint, 1000);
}
