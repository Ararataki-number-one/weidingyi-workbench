import {
  $,
  $$,
  state as s,
  mode,
  on,
  emit,
  themes,
  icon,
  btn,
  esc,
  enc,
  api,
  post,
  setToken,
  report,
  toast,
  modal,
  refreshProductivity,
  checkAppUpdate,
  getUpdaterStatus,
  listenUpdater,
} from './api.js';
import {
  views,
  subagentSwitch,
  render,
  fleetList,
  refreshConversation,
  refreshSessionsUI,
  paintLive,
  inspector,
  jobsUI,
  copyPair,
} from './views.js';
import { boxesView, widgets, refreshFiles } from './deskbox.js';
import { mountIsland } from './island.js';
const isDesktopApp = Boolean(window.__TAURI_INTERNALS__);
const native = isDesktopApp ? import('./native-bridge.js') : null;

const key = 'symhub.desktop',
  body = document.body;
let stream,
  debounce,
  pending = false,
  saving = false,
  routeId = 0,
  filter = 'all',
  initialized = false;

s.openTabs = [];
s.inspectorTab = 'session';

const readLocal = () => {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
};
function layout(value) {
  s.desktop = { theme: 'obsidianDark', detached: {}, ...value };
  if (!Object.hasOwn(themes, s.desktop.theme)) s.desktop.theme = 'obsidianDark';
  document.documentElement.dataset.theme = s.desktop.theme;
  try {
    localStorage.setItem(key, JSON.stringify(s.desktop));
  } catch {}
  $$('.appearances button').forEach((b) =>
    b.setAttribute('aria-pressed', String(s.desktop.theme === b.dataset.theme)),
  );
  $('meta[name=theme-color]').content = getComputedStyle(document.documentElement)
    .getPropertyValue('--canvas')
    .trim();
  emit('layout');
}
async function sync(leaving = false) {
  if (!pending || (saving && !leaving)) return;
  pending = false;
  saving = true;
  const value = s.desktop;
  try {
    if (isDesktopApp) await (await native).saveWeb(value, leaving);
    else await api('state/desktop', 'PUT', value, { keepalive: leaving });
    if (value === s.desktop) localStorage.removeItem(key + '.dirty');
  } catch (err) {
    pending = true;
    report(err);
  } finally {
    saving = false;
    if (pending && !leaving) {
      clearTimeout(debounce);
      debounce = setTimeout(sync, 3000);
    }
  }
}
on('save', (patch) => {
  pending = true;
  layout({ ...s.desktop, ...patch });
  localStorage.setItem(key + '.dirty', '1');
  clearTimeout(debounce);
  debounce = setTimeout(sync, 320);
});
window.addEventListener('pagehide', () => sync(true));
window.addEventListener('online', () => sync());
matchMedia('(prefers-color-scheme: dark)').onchange = () => layout(s.desktop);

function cycleTheme() {
  const order = ['obsidianDark', 'defaultLight', 'warmStudio'];
  const current =
    s.desktop.theme === 'system'
      ? matchMedia('(prefers-color-scheme: dark)').matches
        ? 'obsidianDark'
        : 'defaultLight'
      : s.desktop.theme;
  emit('save', { theme: order[(order.indexOf(current) + 1) % order.length] });
}

const navGlyphs = {
  overview: 'overview',
  ai: 'ai',
  desktop: 'desktop',
  island: 'island',
  remote: 'remote',
  settings: 'settings',
};
const shortLabels = {
  overview: '总览',
  ai: 'AI 会话',
  desktop: '桌面',
  island: '灵动岛',
  remote: '控屏',
  settings: '设置',
};

function rememberTab(session) {
  if (!session?.id || !session?.provider) return;
  const tabKey = session.provider + ':' + session.id;
  const existing = s.openTabs.find((t) => t.key === tabKey);
  if (existing) {
    existing.title = session.title || existing.title;
    existing.status = session.status || existing.status;
    return;
  }
  s.openTabs.push({
    key: tabKey,
    id: session.id,
    provider: session.provider,
    title: session.title || session.preview || '未命名会话',
    status: session.status || 'idle',
  });
  if (s.openTabs.length > 6) s.openTabs.shift();
}

function chrome() {
  const shell = $('#shell');
  if (mode === 'island') {
    shell.replaceChildren();
    return;
  }
  const railButtons = Object.entries(views)
    .map(
      ([id, title]) =>
        `<button class="rail-btn" data-view="${id}" title="${title}" aria-label="${title}">${icon(navGlyphs[id] || 'spark', 19)}<span class="rail-label">${shortLabels[id] || title}</span></button>`,
    )
    .join('');
  shell.innerHTML = `<nav class="rail" id="mainNav" aria-label="主视图">
      <button class="rail-brand" data-view="overview" title="Undef 工作台" aria-label="Undef"><img src="/icon.png" alt="Undef"></button>
      <div class="rail-items">${railButtons}</div>
      <div class="rail-foot">
        <button class="rail-btn" data-act="cycle-theme" title="切换主题 · Alt+Shift+T" aria-label="切换主题">${icon('theme', 18)}</button>
      </div>
    </nav>
    <header class="nav" id="topbar"><div class="nav-in">
      <div class="brand">
        <button class="icon fleet-toggle" data-act="fleet-drawer" title="会话侧栏" aria-label="会话侧栏">${icon('sidebar', 18)}</button>
        <button class="brand-btn" data-view="overview" aria-label="Undef"><img class="brand-wordmark" src="/wordmark.png" alt="Undef"></button>
        <span class="brand-sep" aria-hidden="true">/</span>
        <span class="view-crumb" id="viewCrumb">总览</span>
        <span class="brand-sub" id="topPulse">正在同步状态…</span>
      </div>
      <div class="nav-right">
        <button class="update-pill" data-act="open-update" hidden></button>
        <button class="pill-search" data-act="search" aria-label="全局搜索" title="搜索 · / 或 Ctrl+K">${icon('search', 14)}<span>搜索</span><kbd>/</kbd></button>
        ${btn('cycle-theme', 'theme', '切换主题 · Alt+Shift+T', 'data-mobile-only')}
        ${btn('inspector', 'right', '切换检查器')}
      </div>
    </div></header>
    <aside class="sidebar" id="fleetSidebar">
      <div class="sidebar-head">
        <h3>AI 舰队</h3>
        <div class="tools">${btn('new-chat', 'plus', '新建 AI 任务')}</div>
      </div>
      <label class="filter">${icon('search', 15)}<input type="search" placeholder="搜索会话、项目或模型…" aria-label="搜索会话"></label>
      <div class="segments">${['all', 'codex', 'antigravity'].map((p, i) => `<button type="button" data-filter="${p}">${['全部', 'Codex', 'AG'][i]}</button>`).join('')}</div>
      ${subagentSwitch()}
      <div id="quick"></div>
      <footer class="fleet-foot">
        <span id="connection-label" class="conn-text">连接中</span>
        <span id="fleet-stat" class="fleet-stat"></span>
        <small>v${esc(s.health.version)}</small>
      </footer>
    </aside>
    <main class="page"><h1 hidden></h1><div id="view" class="stack"></div></main>
    <div id="shade"></div>
    <aside class="inspector" id="rightInspector">
      <div class="inspector-head">
        <div class="inspector-tabs" role="tablist" aria-label="检查器视图">
          <button type="button" role="tab" data-insp="session" aria-selected="true">会话</button>
          <button type="button" role="tab" data-insp="files" aria-selected="false">目录</button>
          <button type="button" role="tab" data-insp="host" aria-selected="false">主机</button>
        </div>
        ${btn('inspector', 'x', '收起检查器')}
      </div>
      <div id="inspection"></div>
    </aside>`;
  $('.filter input').oninput = quick;
  $('#shade').onclick = () => {
    body.classList.remove('drawer', 'fleet-open');
  };
  quick();
}

function quick() {
  if (!$('#quick')) return;
  const q = $('.filter input')?.value.toLowerCase() || '';
  $$('[data-filter]').forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.filter === filter)),
  );
  const filtered = s.sessions.filter(
    (a) =>
      (filter === 'all' || a.provider === filter) &&
      [a.title, a.preview, a.model, a.cwd].join(' ').toLowerCase().includes(q),
  );
  $('#quick').innerHTML = fleetList(filtered);
}

function route() {
  const [view, provider, id] = location.hash.slice(1).split('/');
  return {
    view: mode === 'desktop' ? 'desktop' : Object.hasOwn(views, view) ? view : 'overview',
    provider,
    id: id ? decodeURIComponent(id) : undefined,
  };
}

async function navigate(options) {
  let { view = 'overview', provider, id, cwd, target, fresh = false } = options;
  if (!Object.hasOwn(views, view)) return;

  // Orca-style UX: entering AI view without explicit fresh/cwd/draft auto-opens the active or latest thread
  if (view === 'ai' && !id && !fresh && !cwd && !options.draft && s.sessions.length) {
    const preferred =
      s.selected ||
      s.sessions.find((item) => item.status === 'running') ||
      s.sessions[0];
    if (preferred?.id && preferred?.provider) {
      provider = preferred.provider;
      id = preferred.id;
    }
  }

  const hash = '#' + view + (id ? '/' + enc(provider) + '/' + enc(id) : '');
  if (mode === 'island' || (mode === 'desktop' && view !== 'desktop')) {
    sessionStorage.setItem('undef.open', JSON.stringify({ cwd, target, draft: options.draft }));
    location.assign('/' + hash);
    return;
  }
  if (mode === 'workbench' && hash !== location.hash && (location.hash || view !== 'overview'))
    history.pushState(null, '', hash);
  body.classList.remove('drawer', 'fleet-open');
  const ticket = ++routeId;
  let selected;
  if (id && view === 'ai') {
    try {
      selected = await api('ai/sessions/' + enc(provider) + '/' + enc(id));
      rememberTab(selected);
    } catch (err) {
      report(err);
    }
  }
  if (ticket !== routeId) return;
  s.view = view;
  s.selected = selected;
  $('h1').textContent = views[view];
  if ($('#viewCrumb')) $('#viewCrumb').textContent = views[view];
  body.dataset.view = view;
  $$('#mainNav [data-view]').forEach((b) => {
    const active = view === b.dataset.view;
    b.setAttribute('aria-current', String(active));
    b.classList.toggle('is-on', active);
  });
  window.scrollTo(0, 0);
  render($('#view'), { ...options, fresh });
  if (view === 'settings' && target === 'config')
    requestAnimationFrame(() => $('#config')?.scrollIntoView({ block: 'center' }));
  if (view === 'settings' && target === 'app-update')
    requestAnimationFrame(() => $('#app-update')?.scrollIntoView({ block: 'start' }));
  quick();
}

on('updater_checked', ({ hasUpdate, latestVersion }) => {
  const pill = $('.update-pill');
  if (!pill) return;
  pill.hidden = !hasUpdate;
  pill.textContent = '新版本 v' + latestVersion;
});
on('navigate', navigate);
window.onpopstate = () => {
  if (initialized && mode === 'workbench') navigate(route());
};

document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const { act, view, session, provider, filter: value, insp, closeTab } = b.dataset;
  if (closeTab) {
    e.stopPropagation();
    const idx = s.openTabs.findIndex((t) => t.key === closeTab);
    if (idx >= 0) s.openTabs.splice(idx, 1);
    const activeKey = s.selected ? s.selected.provider + ':' + s.selected.id : '';
    if (activeKey === closeTab) {
      const next = s.openTabs[idx] || s.openTabs[idx - 1];
      if (next) navigate({ view: 'ai', provider: next.provider, id: next.id });
      else navigate({ view: 'ai', fresh: true });
    } else if (s.view === 'ai') {
      render($('#view'), {});
    }
    return;
  }
  if (insp) {
    s.inspectorTab = insp;
    $$('[data-insp]').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.insp === insp)));
    inspector();
    return;
  }
  if (view) navigate({ view, target: b.dataset.target });
  if (session) navigate({ view: 'ai', provider, id: session });
  if (value) {
    filter = value;
    quick();
  }
  if (act === 'new-chat') navigate({ view: 'ai', fresh: true });
  if (act === 'insp-codex' && b.dataset.cwd) navigate({ view: 'ai', cwd: b.dataset.cwd, fresh: true });
  if (act === 'insp-open' && b.dataset.cwd) post('deskbox/open', { targetPath: b.dataset.cwd }).catch(report);
  if (act === 'fleet-drawer') {
    body.classList.remove('drawer');
    body.classList.toggle('fleet-open');
  }
  if (act === 'search') search();
  if (act === 'open-update') navigate({ view: 'settings', target: 'app-update' });
  if (act === 'copy-pair') copyPair().catch(report);
  if (act === 'inspector') {
    body.classList.remove('fleet-open');
    body.classList.toggle('drawer');
  }
  if (act === 'cycle-theme') cycleTheme();
  if (act === 'toggle-island') {
    const visible = body.classList.toggle('show-island');
    b.setAttribute('aria-pressed', String(visible));
  }
});

function marked(text, q) {
  const value = String(text || ''),
    at = value.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0) return esc(value);
  return (
    esc(value.slice(0, at)) +
    '<mark>' +
    esc(value.slice(at, at + q.length)) +
    '</mark>' +
    esc(value.slice(at + q.length))
  );
}
function search() {
  if ($('#login').open) return;
  const el = modal(
    '全局记忆搜索',
    '<input autofocus type="search" placeholder="搜索 AI 会话、真实文件、便签、待办…"><div id="results"></div>',
  );
  const input = $('input', el),
    out = $('#results', el);
  let timer,
    request,
    results = [];
  input.focus();
  input.oninput = () => {
    clearTimeout(timer);
    request?.abort();
    out.replaceChildren();
    const q = input.value.trim();
    if (!q) return;
    timer = setTimeout(async () => {
      request = new AbortController();
      try {
        const data = await api('search?q=' + enc(q), 'GET', undefined, { signal: request.signal });
        if (q !== input.value.trim()) return;
        results = data.results.map((r) => ({
          ...r,
          kind: ['codex', 'antigravity'].includes(r.provider) ? 'session' : r.kind || r.type,
        }));
        out.innerHTML =
          Object.entries({ session: 'AI 会话', file: '真实文件', note: '便签', todo: '待办' })
            .map(([kind, name]) => {
              const html = results
                .map((r, i) =>
                  r.kind === kind
                    ? `<button data-result="${i}"><b class="ellipsis">${marked(r.title || r.text || r.id, q)}</b><small class="ellipsis">${marked(r.snippet || r.body || r.preview, q)}</small></button>`
                    : '',
                )
                .join('');
              return html ? `<h3>${name}</h3>${html}` : '';
            })
            .join('') || '<small>未找到匹配内容</small>';
      } catch (err) {
        if (err.name !== 'AbortError') out.textContent = err.message;
      }
    }, 160);
  };
  out.onclick = (e) => {
    const item = results[e.target.closest('button')?.dataset.result];
    if (!item) return;
    el.close();
    navigate(
      item.kind === 'session'
        ? { view: 'ai', id: item.id, provider: item.provider }
        : { view: 'desktop', target: item },
    );
  };
  input.onkeydown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      el.close();
      return;
    }
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      $('button', out)?.click();
    }
  };
  el.onclose = () => {
    clearTimeout(timer);
    request?.abort();
  };
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    body.classList.remove('drawer', 'fleet-open');
    if ($('#modal')?.open) $('#modal').close();
  }
  if (e.altKey && e.shiftKey && e.code === 'KeyT' && initialized) {
    e.preventDefault();
    if (!e.repeat) cycleTheme();
    return;
  }
  if (
    (e.key === '/' &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !e.target.closest('input,textarea,select,[contenteditable]')) ||
    ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')
  ) {
    e.preventDefault();
    search();
  }
});
document.addEventListener('change', async ({ target }) => {
  if (!target.matches('[data-subagents]')) return;
  const previous = !!s.includeSubagents;
  s.includeSubagents = target.checked;
  function reflect(busy) {
    for (const field of $$('[data-subagents]')) {
      field.checked = s.includeSubagents;
      field.disabled = busy;
    }
  }
  reflect(true);
  try {
    await loadSessions();
  } catch (err) {
    s.includeSubagents = previous;
    report(err);
  } finally {
    reflect(false);
  }
});
let sessionRequest = 0;
async function loadSessions() {
  const request = ++sessionRequest;
  const data = await api('ai/sessions?limit=80' + (s.includeSubagents ? '&includeSubagents=1' : ''));
  if (request !== sessionRequest) return;
  const a = s.selected;
  const changed = a && data.sessions.find((item) => item.id === a.id && item.provider === a.provider);
  s.sessions = data.sessions;
  s.ag = data.antigravity || {};
  for (const tab of s.openTabs) {
    const match = s.sessions.find((x) => x.id === tab.id && x.provider === tab.provider);
    if (match) {
      tab.title = match.title || tab.title;
      tab.status = match.status || tab.status;
    }
  }
  if (changed && (changed.updatedAt !== a.updatedAt || changed.messageCount !== a.messageCount))
    refreshConversation().catch(report);
  quick();
  refreshSessionsUI();
  inspector();
}
async function overview() {
  const data = await api('overview');
  s.summary = { ...s.summary, ...data };
  s.ag = data.antigravity || s.ag;
  emit('live');
}
on('live', paintLive);
on('productivity', () => widgets());
on('sessions', () => loadSessions().catch(report));
on('sent', async (result) => {
  s.focusJob = result.jobId;
  try {
    if (result.jobId) {
      const job = await api('ai/jobs/' + enc(result.jobId));
      const current = s.jobs.find((item) => item.id === job.id);
      if (!current || current.status === 'running') jobUpdate(job);
      else jobsUI();
    }
    emit('sessions');
  } catch (err) {
    report(err);
  }
});
function jobUpdate(job) {
  s.jobs = [job, ...s.jobs.filter((j) => j.id !== job.id)].slice(0, 50);
  if (job.status === 'running') s.focusJob = job.id;
  jobsUI();
  paintLive();
  if (job.status !== 'running' && job.sessionId && job.sessionId === s.selected?.id)
    refreshConversation().catch(report);
}
function metrics(m) {
  s.metrics = m;
  const { cpu, memory, network } = m;
  Object.assign(s.summary, { cpu, memory, network });
  s.samples.push({
    cpu: +cpu.percent || 0,
    ram: +memory.percent || 0,
    rx: +network.rxBps || 0,
    tx: +network.txBps || 0,
  });
  if (s.samples.length > 30) s.samples.shift();
  emit('live');
}
let refreshTimer;
function refreshWidgets() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(
    () => Promise.all([refreshProductivity(), overview()]).catch(report),
    120,
  );
}
function connected(value) {
  s.connected = value;
  paintLive();
  const lbl = $('#connection-label');
  if (lbl) {
    lbl.textContent = value ? '已连接' : '重连中';
    lbl.classList.toggle('is-online', value);
  }
  inspector();
}
function listen() {
  stream?.close();
  stream = new EventSource('/api/events');
  listenUpdater(stream);
  const events = {
    metrics,
    island_update: (data) => {
      Object.assign(s.summary, data);
      emit('live');
    },
    ai_job_update: jobUpdate,
    ai_session_event: (ev) => {
      emit('sessions');
      if (ev?.sessionId && ev.sessionId === s.selected?.id) refreshConversation().catch(report);
      if (ev?.title) toast(`${ev.provider === 'antigravity' ? 'Antigravity' : 'Codex'} ${ev.status === 'failed' ? '异常' : '完成'} · ${ev.title}`);
    },
    clipboard_update: refreshWidgets,
    state_update: ({ key: name, value }) => {
      if (name === 'desktop' && !saving && !pending) layout(value);
      if (name === 'boxes') {
        s.boxes = value;
        if (s.view === 'desktop') boxesView();
        paintLive();
        inspector();
        overview().catch(report);
      }
      if (name === 'file') refreshFiles();
      if (name === 'todo' || name === 'note') refreshWidgets();
      if (name === 'tunnel' || name === 'meshcentral') {
        s.health[name] = value;
        s.summary[name] = value;
        paintLive();
        if (s.health.auth?.local) {
          api('auth/pairing')
            .then((p) => {
              s.pairing = p;
              inspector();
            })
            .catch(() => {});
        }
        inspector();
      }
      if (name === 'config')
        api('config')
          .then((c) => (s.config = c))
          .catch(report);
    },
  };
  for (const [name, fn] of Object.entries(events))
    stream.addEventListener(name, (e) => {
      const data = JSON.parse(e.data);
      if (isDesktopApp) native.then(m => m.forward(name, data));
      fn(data);
    });
  let reconnect = false;
  stream.onopen = () => {
    connected(true);
    if (reconnect) {
      if (isDesktopApp)
        getUpdaterStatus()
          .then((data) => emit('updater_progress', data))
          .catch(report);
      refreshWidgets();
      emit('sessions');
      api('state/desktop')
        .then((value) => {
          if (value && !pending && !saving) layout(value);
        })
        .catch(report);
      api('deskbox/boxes')
        .then(({ boxes }) => {
          s.boxes = boxes;
          if (s.view === 'desktop') boxesView();
          paintLive();
        })
        .catch(report);
      api('ai/jobs')
        .then(({ jobs }) => {
          s.jobs = jobs;
          jobsUI();
        })
        .catch(report);
    }
    reconnect = true;
  };
  stream.onerror = () => {
    connected(false);
    api('health').catch(report);
  };
}
function login() {
  stream?.close();
  const el = $('#login');
  if (el.open) return;
  $('#modal').close();
  el.innerHTML = `<form class="stack"><img width="52" height="52" src="/icon.png" alt="Undef" style="border-radius:14px"><h2>配对 Undef</h2><p>在电脑的「机房与设置 → 手机配对」中扫码或复制配对码。</p>
    <input type="password" name="token" required autocomplete="off" placeholder="输入配对码"><span role="alert" class="bad"></span><button class="primary">连接工作台</button></form>`;
  el.oncancel = (e) => e.preventDefault();
  $('form', el).onsubmit = async (e) => {
    e.preventDefault();
    const token = e.target.elements.token.value.trim();
    try {
      await post('auth/login', { token });
      setToken(token);
      el.close();
      el.replaceChildren();
      if (initialized) {
        listen();
        await overview();
        await loadSessions();
        await refreshProductivity();
      } else await start();
    } catch (err) {
      if (el.open) $('[role=alert]', el).textContent = err.message;
      else report(err);
    }
  };
  el.showModal();
}
on('unauthorized', login);
async function start() {
  try {
    const url = new URL(location.href);
    if (url.searchParams.has('token')) {
      setToken(url.searchParams.get('token'));
      url.searchParams.delete('token');
      history.replaceState(null, '', url);
    }
    s.health = await api('health');
    const results = await Promise.allSettled([
      api('state/desktop'),
      api('overview'),
      api('system/metrics'),
      api('productivity/state'),
      api('ai/sessions?limit=80'),
      api('deskbox/boxes'),
      api('ai/jobs'),
      api('config'),
      s.health.auth.local ? api('auth/pairing') : null,
      api('ai/models').catch(() => null),
    ]);
    if ($('#login').open) return;
    const [desktop, summary, m, prod, list, boxes, jobs, config, pairing, aiModels] = results.map(
      (r) => r.value,
    );
    const dirty = localStorage.getItem(key + '.dirty');
    layout(dirty ? readLocal() : desktop || readLocal());
    if (dirty) {
      pending = true;
      sync();
    }
    Object.assign(s, {
      summary: summary || {},
      productivity: prod || s.productivity,
      sessions: list?.sessions || [],
      ag: list?.antigravity || summary?.antigravity || {},
      boxes: boxes?.boxes || [],
      jobs: jobs?.jobs || [],
      config: config || {},
      pairing,
      aiModels: aiModels || {},
    });
    if (m) metrics(m);
    chrome();
    if (isDesktopApp) {
      $('#island')?.remove();
      (await native).connect(navigate);
    } else mountIsland();
    if (mode !== 'island') {
      const extra = JSON.parse(sessionStorage.getItem('undef.open') || '{}');
      sessionStorage.removeItem('undef.open');
      await navigate({ ...route(), ...extra });
    }
    initialized = true;
    listen();
    if (mode !== 'island') setTimeout(() => checkAppUpdate(false).catch(() => {}), 4000);
    for (const result of results) if (result.status === 'rejected') report(result.reason);
    setInterval(() => {
      if (!document.hidden && !$('#login').open) {
        emit('sessions');
        if (mode === 'workbench') overview().catch(report);
      }
    }, 30000);
  } catch (err) {
    if (err.status === 401) return;
    $('#shell').innerHTML =
      '<div class="loading stack">无法连接主机。<button class="primary">重试</button></div>';
    $('.loading button').onclick = () => location.reload();
    if (navigator.onLine) report(err);
  }
}
if (!isDesktopApp && 'serviceWorker' in navigator && isSecureContext)
  navigator.serviceWorker.register('/sw.js').catch(report);
start();
