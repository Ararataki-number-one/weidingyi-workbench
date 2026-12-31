import { $, api, post, esc, enc, icon, modal, clipboard, copy, state, refreshProductivity } from './api.js';
import { invoke, listen, subscribe, saveNative, fail, materials, followMaterial, shellIcons,
  mediaPlayer, cover, transport, progress, volume, forecast, sky, deg, chance, hm } from './native-bridge.js';

const query = new URLSearchParams(location.search), id = query.get('id'), kind = query.get('kind');
const main = $('main'), header = $('header'), section = $('section'), menu = $('#menu');
const names = {folder:'文件夹',notes:'随记',todo:'待办',weather:'天气',music:'音乐'};
const colors = ['#e95050','#f58b37','#f5cd46','#4eb272','#4995ed','#a66beb','#e969ac'];
const tabs = kind==='todo' ? ['全部','今天','重要','已完成'] : ['随记','固定','剪贴板'];
let collapsed=false, height=304, grid=true, debounce, tab=0, color=-1, files=[], box, subpath='', revision=0;
let weather={}, weekly=false, refreshWeather, items=[], loadIcons;
const folder = kind==='folder', compact = ['music','weather'].includes(kind);
const button = (id, glyph, label) => `<button id="${id}" title="${label}" aria-label="${label}">${icon(glyph,16)}</button>`;
const absolute = rel => box.path.replace(/[\\/]+$/, '') + '\\' + rel.replaceAll('/', '\\');
main.classList.add(kind);
header.innerHTML = icon(({folder:'screen',todo:'todo',notes:'clip'})[kind] || 'spark',16) +
  '<h2>'+esc(names[kind])+'</h2>' + (folder ? button('up','back','上一级') : '') +
  '<button id="more" title="更多">···</button>'+button('fold','down','折叠或展开');
function showMenu() {
  const options = {
    ...(folder ? {grid:'图标网格',list:'列表视图',create:'新建文件',show:'资源管理器打开',ai:'用 Codex 在此目录干活'} : {}),
    fold:'折叠胶囊',reload:'刷新', ...materials,
  };
  menu.innerHTML = Object.entries(options).map(([key,label])=>
    `<button data-option="${key}">${label}${[grid?'grid':'list',state.desktop.nativeMaterial||'mica'].includes(key)?'　✓':''}</button>`).join('');
  menu.hidden=false;
}
function renderFiles() {
  const term = $('#filter').value.trim().toLowerCase();
  const list = $('article');
  list.classList.toggle('grid', grid);
  list.innerHTML = files.map((f,i)=>f.name.toLowerCase().includes(term) ?
    `<button class="file" data-file="${i}" title="${esc(f.name)}"><i data-shell="${esc(f.relPath)}">${f.isDir?'📁':'📄'}</i><span>${esc(f.name)}</span></button>` : '').join('') || '<small>没有匹配的文件</small>';
  loadIcons();
}
async function load(path = subpath) {
  const ticket = ++revision;
  const data = await api('deskbox/boxes/'+enc(id)+'/files?subpath='+enc(path));
  if (ticket!==revision) return;
  if (path!==subpath) $('#filter').value='';
  files=data.files;
  subpath=path;
  $('h2').textContent = path.split('/').at(-1) || box.name;
  $('h2').title=absolute(path);
  $('#up').hidden=!path;
  renderFiles();
}
const meta = v=>state.desktop.nativeTasks?.[v.id] || {};
const patch = (v,value)=>saveNative({nativeTasks:{[v.id]:value}});
const notes = kind==='notes';
function renderItems() {
  const {todos,notes:all,clipboard:clips} = state.productivity;
  const today = new Date().toDateString();
  const groups = notes ? [all, all.filter(n=>n.pinned),clips] :
    [todos,todos.filter(t=>new Date(t.createdAt).toDateString()===today),todos.filter(t=>meta(t).star),todos.filter(t=>t.done)];
  const term = $('#filter').value.toLowerCase();
  const clip = notes && tab===2;
  items = groups[tab].filter(v=>(notes || color===-1 || meta(v).color===color) &&
    [v.title,v.text,v.content].join(' ').toLowerCase().includes(term));
  $('.tabs').innerHTML = tabs.map((t,i)=>`<button data-tab="${i}" class="${tab===i?'active':''}">${t} ${groups[i].length}</button>`).join('');
  if (!notes) {
    $('.colors').innerHTML = colors.map((c,i)=>`<button data-color="${i}" style="--c:${c}" aria-label="优先级 ${i+1}" aria-pressed="${color===i}"></button>`).join('');
    $('#clear').disabled = !groups[3].length;
  }
  $('#add').innerHTML = icon('plus',17)+(clip?'推送到电脑':notes?'添加笔记':'添加任务');
  $('article').innerHTML = (clip?'<button id="pull">从电脑拉取</button>':'') + items.map((v,i)=>
    `<div class="row item" data-item="${i}">
      ${notes?'':`<button data-do="done" style="--c:${colors[meta(v).color] || 'currentColor'}" title="完成任务">${v.done?icon('check',14):''}</button>`}
      <button data-do="edit" class="${v.done?'done':''}">${esc(v.title || v.text)}${v.content?'<small>'+esc(v.content)+'</small>':''}</button>
      ${clip?'':`<button data-do="mark" class="${(notes?v.pinned:meta(v).star)?'marked':''}" title="${notes?'固定':'重要'}">${icon(notes?'pin':'star',15)}</button>`}
    </div>`).join('') + (!notes && !items.length?'<div class="empty">没有任务<small>添加一个任务开始吧。</small></div>':'');
}
function edit(v) {
  const clip=notes && tab===2;
  const path = 'productivity/'+(notes?'notes':'todos');
  const fields = notes && !clip ? `<input name="title" placeholder="标题" value="${esc(v?.title)}">
    <textarea name="content" required placeholder="笔记内容">${esc(v?.content)}</textarea>` :
    `<textarea required name="text" placeholder="${clip?'剪贴板':'任务内容'}">${esc(v?.text)}</textarea>` +
    (clip?'':`<select name="priority"><option value="-1">无优先级</option>${['红','橙','黄','绿','蓝','紫','粉'].map((n,i)=>
      `<option value="${i}" ${i===(v?meta(v).color:color)?'selected':''}>${n}色 · 优先级 ${i+1}</option>`).join('')}</select>`);
  modal((v?'编辑':'添加')+(clip?'剪贴板内容':notes?'笔记':'任务'), fields, async body=>{
    const priority=Number(body.priority);
    delete body.priority;
    if (clip) await clipboard('push',body.text);
    else {
      if (notes && !body.title) body.title=body.content.slice(0,18);
      if (notes && !v && tab===1) body.pinned=true;
      const saved = v ? await api(path+'/'+enc(v.id),'PATCH',body) : await post(path,body);
      if (!notes) {
        await patch(saved,{...meta(saved),color:priority,star:meta(saved).star ?? (tab===2)});
        if (!v && tab===3) tab=0;
      }
    }
    await reload();
  });
}
function renderWeather() {
  const w=weather;
  const data = (weekly?w.daily:w.hourly) || [];
  const minutes = time => Number(time?.slice(11,13))*60+Number(time?.slice(14,16));
  const fraction = Math.min(1, Math.max(0,(minutes(w.time)-minutes(w.sunrise))/(minutes(w.sunset)-minutes(w.sunrise)) || 0));
  section.innerHTML = `<div class="row city"><b>${esc(w.city || '天气')}</b>
    <button id="day" class="${weekly?'':'active'}">日</button><button id="week" class="${weekly?'active':''}">周</button>${button('reload','refresh','刷新')}</div>
    <div class="conditions">${sky(w,54)}<div><strong>${deg(w.temperature)}C</strong>　${esc(w.text || '正在更新')}<small>体感 ${deg(w.feelsLike)}C</small></div></div>
    <div class="stats"><span><small>湿度</small>${esc(w.humidity ?? '—')}%</span><span><small>风力</small>${esc(w.windSpeed ?? '—')} km/h</span><span><small>降水</small>${esc(chance(w.hourly?.[0]))}</span></div>
    <div class="sun"><div><small>日出</small>${esc(hm(w.sunrise))}</div>
      <div><small>紫外线　${esc(w.uv ?? '—')}</small>
      <svg viewBox="0 0 200 25" preserveAspectRatio="none"><path d="M1 21Q100 -9 199 21" stroke="#dca449" fill="none" stroke-width="1.5"/><circle cx="${1+198*fraction}" cy="${21-60*fraction*(1-fraction)}" r="3" fill="#ffd271" stroke="#ad854c"/></svg></div>
      <div><small>日落</small>${esc(hm(w.sunset))}</div></div>
    <div class="outlook">${data.slice(0,weekly?6:5).map(v=>`<div><small>${esc(weekly?v.date?.slice(5):hm(v.time))}</small>${sky(v,23)}${deg(weekly?v.max:v.temperature)}<small>${weekly?deg(v.min):esc(chance(v))}</small></div>`).join('')}</div>`;
}
async function reload() {
  if (folder) {
    box=(await api('deskbox/boxes')).boxes.find(b=>b.id===id);
    if (box) await load();
  } else if (kind==='weather') await refreshWeather();
  else if (kind==='music') await refreshMusic();
  else { await refreshProductivity(); renderItems(); }
}
let refreshMusic;
function fold() {
  main.classList.toggle('collapsed',collapsed);
  section.hidden=collapsed;
  menu.hidden=true;
}
async function init() {
  const {getCurrentWindow,LogicalSize}=window.__TAURI__.window;
  const w=getCurrentWindow();
  const layout=await api('state/desktop') || {};
  state.desktop=layout;
  const prefs=layout.nativeBoxes?.[id] || {};
  collapsed=!!prefs.collapsed;
  height=prefs.height || Math.max(138,innerHeight);
  grid=prefs.view!=='list';
  fold();
  followMaterial();
  // Programmatic layout changes must not pin a widget to its old slot.
  let manual = false;
  function save() {
    clearTimeout(debounce);
    debounce=setTimeout(async ()=>{
      try {
        const {x,y}=await w.outerPosition();
        if (!collapsed) height=Math.max(138,innerHeight);
        const prior = state.desktop.nativeBoxes?.[id] || {};
        const geometry = manual || prior.x != null ? {x,y,width:innerWidth,height} : collapsed ? {height} : {};
        manual = false;
        await saveNative({nativeBoxes:{[id]:{...prior,...geometry,collapsed,view:grid?'grid':'list'}}});
      } catch(e) { fail(e); }
    },320);
  }
  main.onmousedown=e=>{
    if (e.button || e.target.closest('button,input,nav,aside,select,textarea')) return;
    if (compact || e.target.closest('header')) {
      manual=true;
      w.startDragging().catch(fail);
    }
  };
  $('aside').onmousedown=e=>{
    e.preventDefault();
    manual=true;
    w.startResizeDragging('SouthEast').catch(fail);
  };
  await w.onMoved(()=>{if (manual) save();});
  await w.onResized(()=>{if (manual) save();});
  if (folder || !compact) {
    section.innerHTML=(folder?'':`<div class="row"><nav class="tabs"></nav>${notes?button('search','search','搜索'):''}</div>
      ${notes?'':'<div class="colors"></div>'}`) +
      '<input hidden type="search" id="filter" placeholder="搜索">' +
      (folder?'':'<button id="add"></button>') + '<article></article>' +
      (kind==='todo'?'<button id="clear">清除已完成</button>':'');
    if (folder) {
      $('#more').insertAdjacentHTML('beforebegin',button('search','search','搜索')+button('view','overview','网格或列表'));
      loadIcons=shellIcons($('article'));
      $('article').ondblclick = async e=>{
        const f=files[e.target.closest('[data-file]')?.dataset.file];
        if (!f) return;
        try {
          if (f.isDir) await load(f.relPath);
          else await invoke('open_box_file',{relative:f.relPath}).catch(()=>post('deskbox/open',{targetPath:absolute(f.relPath)}));
        } catch(err) {fail(err);}
      };
    }
    $('#filter').oninput=folder?renderFiles:renderItems;
  } else if (kind==='music') {
    section.innerHTML=`<div class="vinyl">${cover}</div><div class="song"><b class="track"></b><small class="artist"></small>${progress}${transport(true)}${volume}</div>`;
    refreshMusic=mediaPlayer().refresh;
    $('.volume').hidden=true;
  } else {
    renderWeather();
    refreshWeather=forecast(v=>{weather=v;renderWeather();});
  }
  document.oncontextmenu=e=>{
    if(e.target.closest('input,textarea')) return;
    e.preventDefault();
    if(!collapsed) showMenu();
  };
  document.onkeydown=e=>{if(e.key==='Escape') menu.hidden=true;};
  main.onclick=async e=>{
    const b=e.target.closest('button');
    if (!menu.hidden && !b?.dataset.option) {menu.hidden=true; return;}
    if (!b) return;
    const action=b.dataset.option || b.id;
    menu.hidden=true;
    try {
      if (action==='more' && !collapsed) return showMenu();
      if (action==='fold' || (collapsed && action==='more')) {
        if (!collapsed) height=Math.max(138,innerHeight);
        collapsed=!collapsed;
        fold();
        await w.setSize(new LogicalSize(innerWidth,collapsed?44:height));
        save();
      }
      if (Object.hasOwn(materials,action)) await saveNative({nativeMaterial:action});
      if (action==='reload') await reload();
      if (action==='search') {
        const field=$('#filter');
        field.hidden=!field.hidden;
        field.value='';
        field.oninput();
        if (!field.hidden) field.focus();
      }
      if (['grid','list','view'].includes(action)) {
        grid=action==='view'?!grid:action==='grid';
        renderFiles(); save();
      }
      if (action==='up') await load(subpath.split('/').slice(0,-1).join('/'));
      if (action==='show') await post('deskbox/open',{targetPath:absolute(subpath)});
      if (action==='ai') await invoke('open_main_route',{route:'#ai',cwd:absolute(subpath)});
      if (action==='create') modal('新建文件','<input required name="name" placeholder="文件名"><textarea name="content" placeholder="内容"></textarea>',
        async fields=>{await post('deskbox/new-file',{boxId:id,subpath,...fields,overwrite:false}); await load();});
      if (action==='volumeButton') $('.volume').hidden=!$('.volume').hidden;
      if (['day','week'].includes(action)) {weekly=action==='week';renderWeather();}
      if (action==='add') edit();
      if (action==='pull') {await clipboard('pull');renderItems();}
      if (action==='clear') {
        const cleanup={};
        for (const v of state.productivity.todos.filter(t=>t.done)) {
          await api('productivity/todos/'+enc(v.id),'DELETE');
          cleanup[v.id]=null;
        }
        await saveNative({nativeTasks:cleanup});
        await reload();
      }
      if (b.dataset.tab) {tab=+b.dataset.tab;renderItems();}
      if (b.dataset.color) {color=color===+b.dataset.color?-1:+b.dataset.color;renderItems();}
      if (b.dataset.do) {
        const v=items[b.closest('[data-item]').dataset.item];
        if (b.dataset.do==='edit') return notes && tab===2 ? await copy(v.text) : edit(v);
        if (b.dataset.do==='done') await api('productivity/todos/'+enc(v.id),'PATCH',{done:!v.done});
        else if (notes) await api('productivity/notes/'+enc(v.id),'PATCH',{pinned:!v.pinned});
        else await patch(v,{...meta(v),star:!meta(v).star});
        await reload();
      }
    } catch(err) {fail(err);}
  };
  subscribe(name=>{
    if ((folder && ['file','boxes'].includes(name)) ||
        (!compact && !folder && ['todo','note','clipboard_update'].includes(name))) reload().catch(fail);
    if (name==='layout' && kind==='todo') renderItems();
  });
  await listen('native-refresh',()=>reload().catch(fail));
  if (!compact) await reload();
}
if (window.__TAURI_INTERNALS__) init().catch(fail);
