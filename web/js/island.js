import {
  $,
  $$,
  on,
  emit,
  state,
  esc,
  icon,
  btn,
  report,
  send,
  clipboard,
  copy,
  speed,
  pct,
  chart,
  host,
  elapsed,
  toast,
} from './api.js';

const labels = { ai: 'AI 动态', net: '实时网速', sys: '硬件负载', timer: '专注计时', clip: '跨端剪贴板' };
const ids = Object.keys(labels);
const island = $('#island');
let capsule, panel, opened, drag, ignoreClick;
let timer = { total: 1500, left: 1500, end: 0 };
try {
  Object.assign(timer, JSON.parse(localStorage.getItem('symhub.timer')));
} catch {}
const remaining = () => (timer.end ? Math.max(0, Math.ceil((timer.end - Date.now()) / 1000)) : timer.left);
const clock = () =>
  [Math.floor(remaining() / 60), remaining() % 60].map((n) => String(n).padStart(2, '0')).join(':');
function setTimer(action, seconds) {
  if (action === 'toggle') {
    timer.left = remaining() || timer.total;
    timer.end = timer.end ? 0 : Date.now() + timer.left * 1000;
  } else {
    timer.total = seconds || timer.total;
    timer.left = action === 'finished' ? 0 : timer.total;
    timer.end = 0;
  }
  localStorage.setItem('symhub.timer', JSON.stringify(timer));
  tick();
}
function tick() {
  if (timer.end && !remaining()) {
    setTimer('finished');
    toast('专注计时已结束');
    return;
  }
  $$('[data-clock]', island).forEach((el) => (el.textContent = clock()));
  const timerPill = $('[data-pill-id=timer]', island);
  timerPill?.setAttribute('aria-label', labels.timer + ' ' + clock());
  const toggle = $('[data-op=toggle]', panel);
  if (toggle) toggle.textContent = timer.end ? '暂停' : remaining() === timer.total ? '开始' : '继续';
  $('[data-pill-id=timer]', island)?.classList.toggle('running', !!timer.end);
}
const detached = () => state.desktop.detached || {};
const clamp = (n, hi) => Math.max(6, Math.min(Number(n) || 6, hi - 6));
function position(el, x, y) {
  const point = { x: clamp(x, innerWidth - el.offsetWidth), y: clamp(y, innerHeight - el.offsetHeight) };
  el.style.left = point.x + 'px';
  el.style.top = point.y + 'px';
  return point;
}
function place() {
  $$('[data-detached-pill]', island).forEach((el) => {
    const point = detached()[el.dataset.detachedPill];
    if (point) position(el, point.x, point.y);
  });
  if (opened) {
    const anchor = $('[data-pill-id="' + opened + '"]', island);
    const r = (detached()[opened] ? anchor : capsule).getBoundingClientRect();
    position(
      panel,
      r.left + (r.width - panel.offsetWidth) / 2,
      r.bottom + 10 + panel.offsetHeight > innerHeight && r.top > innerHeight / 2
        ? r.top - panel.offsetHeight - 10
        : r.bottom + 10,
    );
  }
}
function renderLayout() {
  if (drag) return;
  $$('.detached-pill', island).forEach((el) => el.remove());
  capsule.replaceChildren();
  for (const id of ids) {
    const pill = document.createElement('button');
    pill.className = 'module';
    pill.dataset.pillId = id;
    pill.setAttribute('aria-label', labels[id]);
    pill.setAttribute('aria-controls', 'island-panel');
    pill.setAttribute('aria-expanded', String(opened === id));
    pill.innerHTML = icon({ ai: 'spark', sys: 'cpu' }[id] || id, 17) + '<span class="readout"></span>';
    if (detached()[id]) {
      const card = document.createElement('div');
      card.className = 'detached-pill liquid';
      card.dataset.detachedPill = id;
      card.innerHTML = btn('merge', 'merge', '融合回岛', `data-id="${id}"`);
      card.prepend(pill);
      island.append(card);
    } else capsule.append(pill);
  }
  if (!capsule.children.length) capsule.innerHTML = '<b>SymHub</b>';
  capsule.insertAdjacentHTML('beforeend', btn('expand', 'down', '展开灵动岛'));
  update();
  place();
}
function readout(id, html, title) {
  const el = $('[data-pill-id="' + id + '"]', island);
  const span = $('.readout', el);
  if (span.innerHTML !== html) span.innerHTML = html;
  el.setAttribute('aria-label', labels[id] + ' ' + span.textContent);
  el.title = labels[id] + ' · ' + title + ' · 拖出停放';
}
function update() {
  const { ai = {}, network = {}, cpu = {}, memory = {}, clipboard: clip = {} } = state.summary;
  const preview = ai.preview || state.sessions[0]?.preview || '暂无对话';
  const split = `Codex ${ai.codex ?? 0} · Antigravity ${ai.antigravity ?? 0}`;
  readout(
    'ai',
    `<i class="beacon ${ai.active || ai.runningJobs ? 'live' : ''}"></i>AI ${ai.active ?? 0}<small>${split}<br>${esc(preview)}</small>`,
    split + ' ' + preview,
  );
  readout(
    'net',
    `<span>↑ ${speed(network.txBps)}</span><span>↓ ${speed(network.rxBps)}</span>`,
    '上传 / 下载',
  );
  readout('sys', `<span>CPU ${pct(cpu.percent)}</span><span>RAM ${pct(memory.percent)}</span>`, 'CPU · RAM');
  readout(
    'clip',
    `${clip.count ?? 0}<small>${esc(clip.preview || '暂无内容')}</small>`,
    clip.preview || '剪贴板',
  );
  if (!$('[data-clock]', $('[data-pill-id=timer]', island)))
    readout('timer', '<span data-clock></span>', '番茄钟');
  tick();
  if (opened === 'ai') {
    $('#ai-preview', panel).textContent = preview;
    $('#ai-count', panel).textContent = split;
  }
  if (['sys', 'net'].includes(opened)) {
    $('#graph', panel).innerHTML = chart(opened === 'net');
    $('#graph-caption', panel).textContent =
      opened === 'net'
        ? '↓ ' + speed(network.rxBps) + '　 ↑ ' + speed(network.txBps)
        : 'CPU ' + pct(cpu.percent) + '　RAM ' + pct(memory.percent);
    $('#machine', panel).textContent = host() + ' · 运行 ' + elapsed();
  }
}
function renderClips() {
  if (opened !== 'clip') return;
  $('#clips', panel).innerHTML =
    state.productivity.clipboard
      .slice(0, 5)
      .map(
        (c, i) =>
          `<div class="row"><span class="ellipsis grow">${esc(c.text)}</span>${btn('copy', 'copy', '复制', `data-index="${i}"`)}${btn('dispatch', 'codex', '发给 Codex', `data-index="${i}"`)}</div>`,
      )
      .join('') || '<small>暂无剪贴板记录</small>';
}
function expand(id) {
  opened = id;
  panel.hidden = !id;
  $$('[data-pill-id]', island).forEach((b) =>
    b.setAttribute('aria-expanded', String(b.dataset.pillId === id)),
  );
  if (!id) return;
  const graph = '<strong id="graph-caption"></strong><div id="graph"></div><small id="machine"></small>';
  const contents = {
    ai: `<small id="ai-count"></small><p id="ai-preview"></p>
      <form class="stack"><textarea name="prompt" placeholder="快速发起新任务…" required></textarea>
      <div class="row"><select name="provider"><option value="codex">Codex</option><option value="antigravity">Antigravity</option></select>
      <button class="primary">${icon('send')} 发送</button></div></form><button data-op="ai">打开 AI 会话 ${icon('next')}</button>`,
    sys: graph,
    net: graph,
    timer: `<strong class="clock" data-clock></strong>
      <form class="row">${[25, 10, 5].map((n) => `<button type="button" class="action" data-min="${n}">${n}m</button>`).join('')}
      <input aria-label="自定义分钟" name="minutes" placeholder="分钟" type="number" required min="1" max="1440"><button>设定</button></form>
      <div class="row"><button class="primary grow" data-op="toggle">开始</button><button class="action" data-op="reset">重置</button></div>`,
    clip: `<div id="clips"></div><form class="stack"><textarea required name="text" placeholder="推送内容到电脑…"></textarea>
      <div class="row"><button class="action" type="button" data-op="pull">从电脑拉取</button><button class="primary">推送到电脑</button></div></form>`,
  };
  panel.innerHTML = `<div class="row"><h2>${labels[id]}</h2>${btn('collapse', 'x', '收起')}</div>${contents[id]}`;
  renderClips();
  update();
  place();
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
    panel.animate(
      [
        { opacity: 0, transform: 'scale(.91) translateY(-9px)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: 240, easing: 'cubic-bezier(.2,.85,.2,1)' },
    );
}
function persist(id, point, origin) {
  const from = origin || $('[data-pill-id="' + id + '"]', island)?.getBoundingClientRect();
  const next = { ...detached() };
  if (point) next[id] = point;
  else delete next[id];
  emit('save', { detached: next });
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const destination = $('[data-pill-id="' + id + '"]', island);
    const bounds = destination.getBoundingClientRect();
    const dx = from.left - bounds.left,
      dy = from.top - bounds.top;
    destination.animate(
      [
        { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(.92)', opacity: 0.55 },
        { transform: 'translate(0,0) scale(1)', opacity: 1 },
      ],
      { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' },
    );
  }
}
function distance(x, y) {
  const r = capsule.getBoundingClientRect();
  return Math.hypot(Math.max(0, r.left - x, x - r.right), Math.max(0, r.top - y, y - r.bottom));
}
function start(e) {
  const button = e.target.closest('[data-pill-id]');
  if (!button || drag || e.button !== 0 || !e.isPrimary) return;
  ignoreClick = false;
  const el = button.closest('.detached-pill') || button,
    r = el.getBoundingClientRect();
  drag = {
    id: button.dataset.pillId,
    pointer: e.pointerId,
    el,
    x: e.clientX,
    y: e.clientY,
    dx: e.clientX - r.left,
    dy: e.clientY - r.top,
  };
  button.setPointerCapture(e.pointerId);
}
function move(e) {
  if (!drag || drag.pointer !== e.pointerId) return;
  const { x, y, el, dx, dy, id } = drag;
  if (!drag.ghost) {
    if (Math.hypot(e.clientX - x, e.clientY - y) <= 8) return;
    expand(null);
    const ghost = el.cloneNode(true);
    ghost.classList.add('ghost', 'liquid');
    ghost.setAttribute('inert', '');
    ghost.removeAttribute('data-detached-pill');
    document.body.append(ghost);
    drag.ghost = ghost;
    el.classList.add('dragging');
  }
  drag.point = position(drag.ghost, e.clientX - dx, e.clientY - dy);
  capsule.classList.toggle('magnetic', !!detached()[id] && distance(e.clientX, e.clientY) <= 56);
}
function finish(e, cancel = false) {
  if (!drag || drag.pointer !== e.pointerId) return;
  if (!cancel) move(e);
  const { ghost, id, point, el } = drag;
  drag = null;
  if (!ghost) return;
  const origin = ghost.getBoundingClientRect();
  ghost.remove();
  el.classList.remove('dragging');
  capsule.classList.remove('magnetic');
  ignoreClick = true;
  if (cancel) {
    renderLayout();
    return;
  }
  if (distance(e.clientX, e.clientY) > 56) persist(id, point, origin);
  else if (detached()[id]) persist(id, null, origin);
}
export function mountIsland() {
  island.innerHTML =
    '<div class="capsule liquid" data-island-zone="capsule"></div><section class="island-panel liquid stack" id="island-panel" hidden></section>';
  capsule = $('.capsule', island);
  panel = $('.island-panel', island);
  renderLayout();
  island.addEventListener('pointerdown', start);
  island.addEventListener('pointermove', move);
  island.addEventListener('pointerup', (e) => finish(e));
  island.addEventListener('pointercancel', (e) => finish(e, true));
  island.addEventListener('lostpointercapture', (e) => finish(e, true));
  island.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const { act, op, pillId, id, min, index } = b.dataset;
    if (pillId && ignoreClick && e.detail) {
      ignoreClick = false;
      return;
    }
    try {
      if (pillId) expand(opened === pillId ? null : pillId);
      if (act === 'merge') {
        expand(null);
        persist(id, null);
      }
      if (act === 'expand') expand(opened ? null : $('.module', capsule)?.dataset.pillId || 'ai');
      if (act === 'collapse') expand(null);
      if (op === 'ai') {
        expand(null);
        emit('navigate', { view: 'ai' });
      }
      if (min) setTimer('reset', min * 60);
      if (op === 'toggle' || op === 'reset') setTimer(op);
      if (op === 'pull') await clipboard('pull');
      const item = state.productivity.clipboard[index];
      if (act === 'copy') await copy(item.text);
      if (act === 'dispatch') await send({ provider: 'codex', prompt: item.text });
    } catch (err) {
      report(err);
    }
  });
  panel.onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target,
      fields = Object.fromEntries(new FormData(form));
    const submit = e.submitter;
    if (submit) submit.disabled = true;
    try {
      if (opened === 'timer') setTimer('reset', Number(fields.minutes) * 60);
      else if (opened === 'ai') await send(fields);
      else await clipboard('push', fields.text);
      form.reset();
    } catch (err) {
      report(err);
    } finally {
      if (submit) submit.disabled = false;
    }
  };
  document.addEventListener('pointerdown', (e) => {
    if (opened && !island.contains(e.target)) expand(null);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') expand(null);
  });
  window.addEventListener('resize', place);
  on('layout', renderLayout);
  on('live', update);
  on('productivity', renderClips);
  window.addEventListener('storage', (e) => {
    if (e.key === 'symhub.timer' && e.newValue) {
      Object.assign(timer, JSON.parse(e.newValue));
      tick();
    }
  });
  setInterval(tick, 500);
}
