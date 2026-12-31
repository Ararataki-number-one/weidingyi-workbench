import { $, state, icon, esc, speed, send, api } from './api.js';
import {
  invoke, listen, fail, subscribe, saveNative, cover, eq, transport, volume, progress,
  mediaPlayer, forecast, sky, deg, hm, chance,
} from './native-bridge.js';

const labels = {music:'音乐',timer:'专注计时',weather:'天气',ai:'AI 极速派活'};
const requested = new URLSearchParams(location.search).get('pill');
const pill = Object.hasOwn(labels,requested) ? requested : null;
const main = $('main'), header = $('header'), panel = $('section');
let opened, drag, moving, detached, weather = {}, weekly = false, paintMusic, refreshWeather;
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
  const {ai={},network={}} = state.summary;
  const activity = `<i class="pulse"></i>C ${ai.codex || 0} · AG ${ai.antigravity || 0}`;
  if ($('#counts')) $('#counts').innerHTML = activity;
  if ($('#rate')) $('#rate').textContent = '↓ ' + speed(network.rxBps);
  if ($('#summary')) $('#summary').textContent = `Codex ${ai.codex || 0}　Antigravity ${ai.antigravity || 0}　活跃会话`;
  if ($('#time')) $('#time').textContent = clock();
  if ($('#clock')) {
    const running = timer.end && left();
    $('#clock').textContent = clock();
    $('#play').textContent = running ? '暂停' : left() < (timer.total || 1500) && left() ? '继续' : '开始';
    $('#phase').textContent = running ? '正在倒计时' : !left() ? '计时结束' : '专注计时';
    $('#ring').setAttribute('stroke-dasharray', (100*left()/(timer.total || 1500))+' 100');
    $('#duration').textContent = (timer.minutes || 25) + 'm';
  }
}
function forecastTable() {
  const w = weather, day = w.daily?.[0] || {};
  const data = weekly ? w.daily : w.hourly;
  const cells = Array.from({length:6},(_,i)=>data?.[i] || {});
  const position = Math.min(100,Math.max(0,100*(w.temperature-day.min)/(day.max-day.min) || 0));
  const rows = [
    [weekly?'日期':'当地时间', v=>weekly ? esc(v.date?.slice(5) || '—') : esc(hm(v.time))],
    ['天气',v=>sky(v)],
    [weekly?'最高':'气温',v=>deg(weekly?v.max:v.temperature)],
    [weekly?'最低':'降水概率',v=>weekly?deg(v.min):esc(chance(v))],
    [weekly?'紫外线':'雨量 mm',v=>esc(weekly ? v.uv ?? '—' : v.precipitation?.toFixed(1) ?? '—')],
  ];
  return `<div class="atmosphere ${/雨|雷/.test(w.text)?'rain':''}"></div>
    <div class="conditions">${sky(w,46)}
      <div>${esc(w.city)} <strong>${deg(w.temperature)}</strong><small>${esc(w.text || '正在更新')}　体感 ${deg(w.feelsLike)}</small></div>
      <div class="range"><span>最低<br>${deg(day.min)}</span><span>最高<br>${deg(day.max)}</span><i style="--at:${position}%"></i></div>
    </div>
    <table>${rows.map(([title,fn])=>`<tr><th>${title}</th>${cells.map((v,i)=>'<td>'+fn(v,i)+'</td>').join('')}</tr>`).join('')}</table>
    <footer><button id="refresh">${icon('refresh',14)} ${esc(hm(w.time))} 更新</button><button id="week">${weekly?'逐时预报':'未来6天'}</button></footer>`;
}
function paintWeather() {
  if ($('#sky')) $('#sky').innerHTML = sky(weather) + deg(weather.temperature);
  if (opened === 'weather') $('#forecast').innerHTML = forecastTable();
}
const ear = '<svg class="join" viewBox="0 0 32 22" width="32" height="22"><path fill="#000" d="M0 22Q19 22 15 12Q13 6 13 0H32V22Z"/></svg>';
function strip(force=false) {
  const ids = pill ? [pill] : Object.keys(labels).filter(k=>!state.desktop.nativeDetached?.[k] && k!==opened);
  if (!force && detached===ids.join()) return;
  detached = ids.join();
  const pieces = {
    music:cover+'<span class="track">暂无播放</span>'+eq,
    timer:icon('timer',21)+'<span id="time"></span>',
    weather:'<span id="sky"></span>',
    ai:'<span id="counts"></span><small id="rate"></small>',
  };
  const wasHidden = header.hidden;
  header.hidden = !!opened && !ids.length;
  header.innerHTML = (opened ? ear : '') + (ids.map(k=>
    `<button data-id="${k}" title="${labels[k]} · 点击展开，向下拖出">${pieces[k]}</button>`).join('')
    || '<button id="home">Undef · 打开工作台</button>') +
    (pill ? '<button title="融合回岛" id="fuse">'+icon('merge',16)+'</button>' : '') +
    (opened ? ear : '');
  paint();
  paintMusic?.();
  paintWeather();
  if (opened && !force && wasHidden !== header.hidden) resizePanel(opened).catch(fail);
  if (!opened) {
    const width = pill ? 220 : (ids.length ? ids.reduce((n,k)=>n+({music:152,timer:89,weather:72,ai:163})[k],44) : 200);
    invoke('island_set_bounds',{width,height:66}).catch(fail);
  }
}
const timerPanel = `<div class="focus">
  <div class="dial"><svg viewBox="0 0 60 60"><circle cx="30" cy="30" r="27" stroke="#1b1b1b"/><circle id="ring" cx="30" cy="30" r="27" pathLength="100" stroke="currentColor" transform="rotate(-90 30 30)"/></svg>${icon('timer',27)}</div>
  <div><strong id="clock"></strong><small id="phase"></small></div>
  <button id="preset" title="切换计时长度">${icon('timer',17)}<span id="duration"></span></button></div>
  <div class="transport"><button id="play"></button><button id="reset">重置</button><button id="plus">+1 分钟</button></div>`;
const musicPanel = `<div class="now">${cover}<div><div class="track"></div><small class="artist"></small></div>
  <button class="sound" data-control="play_pause" title="播放或暂停">${eq}</button></div>
  ${progress}${volume}${transport()}`;
const aiPanel = `<div class="row"><i class="pulse"></i><b id="summary"></b></div><div id="sessions"></div>
  <form><textarea required name="prompt" placeholder="输入消息或分派任务…"></textarea>
  <div class="row"><select name="provider"><option value="codex">Codex</option><option value="antigravity">Antigravity</option></select>
  <button type="button" id="home">打开主工作台 ${icon('open',14)}</button><button class="primary">发送</button></div></form>`;
let sessions = [];
async function loadSessions() {
  const {sessions:entries} = await api('ai/sessions?limit=80');
  if (!$('#sessions')) return;
  sessions = entries.filter(s=>s.status==='running');
  $('#sessions').innerHTML = sessions.map((s,i)=>`<button data-session="${i}">${icon(s.provider,16)} ${esc(s.title || s.preview || s.id)}</button>`).join('') || '<small>暂无活跃会话</small>';
}
function resizePanel(id) {
  const height = {music:246,timer:174,weather:266,ai:268}[id] + 22 + (header.hidden ? 0 : 36);
  return invoke('island_set_bounds',{width:494,height});
}
async function expand(id) {
  opened = id;
  main.classList.toggle('open', !!id);
  panel.hidden = !id;
  panel.className = id || '';
  panel.innerHTML = id ? '<button id="close" title="收起" aria-label="收起"></button>' +
    ({timer:timerPanel, music:musicPanel, weather:'<div id="forecast"></div>',ai:aiPanel})[id] : '';
  strip(true);
  if (!id) return;
  await resizePanel(id);
  if (id !== 'ai' || opened !== id) return;
  const form = $('form');
  form.elements.prompt.focus();
  form.onkeydown = e=>{
    if (e.target.name==='prompt' && e.key==='Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  };
  form.onsubmit = async e=>{
    e.preventDefault();
    const b = $('.primary',form);
    if (b.disabled || !form.elements.prompt.value.trim()) return;
    b.disabled = true;
    try {
      await send(Object.fromEntries(new FormData(form)));
      form.elements.prompt.value = '';
      await loadSessions();
    } catch(err) { fail(err); }
    finally { b.disabled=false; }
  };
  await loadSessions();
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

    if (b.id === 'refresh') await refreshWeather();
    if (b.id === 'week') { weekly = !weekly; paintWeather(); }
    if (b.dataset.session) await invoke('open_search_result',{target:sessions[b.dataset.session]});
    if (['play','reset','plus','preset'].includes(b.id)) {
      let minutes = timer.minutes || 25;
      if (b.id==='preset') minutes = ({25:45,45:60,60:5,5:15,15:25})[minutes] || 25;
      if (b.id==='reset' || b.id==='preset') timer={left:minutes*60,total:minutes*60,minutes};
      if (b.id==='plus') {
        timer.total = (timer.total || 1500)+60;
        if (timer.end && left()) timer.end += 60000;
        else timer = {...timer,left:left()+60,end:null};
      }
      if (b.id==='play') {
        const remaining = left();
        if (!remaining) timer.total = minutes*60;
        timer = {...timer,left:remaining,end:timer.end && remaining ? null : Date.now()+(remaining || timer.total)*1000};
      }
      localStorage.setItem(timerKey, JSON.stringify(timer));
      paint();
    }
  } catch(err) { fail(err); }
};
if (window.__TAURI_INTERNALS__) {
  if (!pill || pill==='music') paintMusic = mediaPlayer();
  if (!pill || pill==='weather') refreshWeather = forecast(w=>{weather=w; paintWeather();});
  window.addEventListener('storage',e=>{
    if (e.key===timerKey && e.newValue) {timer=JSON.parse(e.newValue); paint();}
  });
  subscribe((name,data)=>{
    if (name==='layout') strip();
    if (['metrics','island_update'].includes(name)) Object.assign(state.summary,data);
    paint();
  });
  api('overview').then(v=>{Object.assign(state.summary,v);paint();}).catch(fail);
  listen('island:magnetic',v=>main.classList.toggle('magnetic',v));
  document.onkeydown = e=>{if (e.key==='Escape') expand(null).catch(fail);};
  setInterval(paint,1000);
  setInterval(()=>{if (opened==='ai') loadSessions().catch(fail);},10000);
}
