import { $, api, enc, esc, icon } from './api.js';
import { invoke, listen, fail, followMaterial, shellIcons } from './native-bridge.js';

const field = $('input'), grid = $('article'), icons = shellIcons(grid);
let apps = [], matches = [], selected = 0, timer, pending, loaded = 0;
const hide = () => window.__TAURI__.window.getCurrentWindow().hide();
function draw(results = []) {
  const term = field.value.trim().toLowerCase();
  const local = apps.filter(a => a.title.toLowerCase().includes(term));
  matches = [...local, ...results];
  selected = 0;
  grid.innerHTML = matches.map(({title,kind,provider,id,index},i)=>{
    const glyph = index != null ? 'screen' : ['codex','antigravity'].includes(provider) ? provider :
      kind === 'todo' ? 'todo' : kind === 'note' ? 'clip' : 'file';
    const label = esc(title || id);
    return `<button data-index="${i}" title="${label}"><i style="--h:${(i*73+192)%360}" ${index != null ? 'data-shell="'+index+'"' : ''}>${icon(glyph,23)}</i><span>${label}</span></button>`;
  }).join('') || '<p>未找到匹配内容</p>';
  grid.scrollTop = 0;
  icons();
  if (term) grid.firstElementChild?.classList.add('chosen');
}
field.oninput = () => {
  clearTimeout(timer);
  pending?.abort();
  draw();
  const q = field.value.trim();
  if (!q) return;
  timer = setTimeout(async ()=>{
    const controller = pending = new AbortController();
    try {
      const {results} = await api('search?q='+enc(q),'GET',undefined,{signal:controller.signal});
      if (!controller.signal.aborted) draw(results);
    } catch(e) { if (!controller.signal.aborted) fail(e); }
  },150);
};
async function open(item) {
  if (!item) return;
  if (item.index != null) await invoke('launch_app',{index:item.index,name:item.title});
  else await invoke('open_search_result',{target:item});
  await hide();
}
grid.onclick = e => open(matches[e.target.closest('button')?.dataset.index]).catch(fail);
document.onkeydown = e => {
  if (e.isComposing) return;
  if (e.key === 'Escape') return hide();
  if (e.key === 'Enter' && e.target === field) return open(matches[selected]).catch(fail);
  const step = {ArrowLeft:-1, ArrowRight:1, ArrowUp:-6, ArrowDown:6}[e.key];
  if (!step || !matches.length || (Math.abs(step)===1 && field.value && !$('.chosen'))) return;
  e.preventDefault();
  grid.children[selected].classList.remove('chosen');
  selected = Math.min(matches.length-1, Math.max(0,selected + step));
  grid.children[selected].classList.add('chosen');
  grid.children[selected].scrollIntoView({block:'nearest'});
};
async function start() {
  field.value = '';
  field.focus();
  field.oninput();
  if (Date.now()-loaded < 60000) return;
  loaded = Date.now();
  const names = await invoke('list_apps');
  apps = names.map((title,index)=>({title,index}));
  field.oninput();
}
if (window.__TAURI_INTERNALS__) {
  followMaterial();
  $('#close').onclick = hide;
  $('#home').onclick = () => invoke('open_main_route',{route:'#overview'}).then(hide).catch(fail);
  listen('spotlight-open',()=>start().catch(fail));
  start().catch(fail);
}
