import {
  $,
  $$,
  state as s,
  enc,
  esc,
  api,
  post,
  emit,
  icon,
  btn,
  status,
  badge,
  provider,
  number,
  pct,
  bytes,
  speed,
  host,
  elapsed,
  ago,
  bar,
  chart,
  send,
  cwdOptions,
  toast,
  report,
  copy,
  confirmAction,
  remoteCommand,
  themes,
  usage7d,
  on,
  checkAppUpdate,
  downloadWindowsUpdate,
  cancelJob,
  patchAntigravityMeta,
  remoteStreamUrl,
  remoteScreenshotUrl,
} from './api.js';
import { deskbox } from './deskbox.js';
import { islandHub, paintIsland } from './island-hub.js';
export const subagentSwitch = () =>
  `<label class="agent-toggle">子代理<input type="checkbox" role="switch" data-subagents ${s.includeSubagents ? 'checked' : ''}></label>`;
export const views = {
  overview: '总览',
  ai: 'AI 会话',
  desktop: '桌面整理',
  island: '灵动岛',
  remote: '远程控屏',
  settings: '机房与设置',
};
const go = (view, label) =>
  `<button class="link" data-view="${view}">${label} ${icon('next', 14)}</button>`;
const empty = (msg) => `<div class="empty">${esc(msg)}</div>`;
const rows = (items) =>
  items
    .map(
      ([label, value]) =>
        `<div class="row meta"><span>${esc(label)}</span><b>${esc(value ?? '—')}</b></div>`,
    )
    .join('');
const tokenCount = (t) =>
  t == null ? '—' : number(typeof t === 'object' ? (t.total ?? (t.input || 0) + (t.output || 0)) : t);
const shortAgo = (value) => {
  if (!value) return '';
  const diff = Math.max(0, Math.round((Date.now() - Date.parse(value)) / 1000));
  if (!Number.isFinite(diff)) return '';
  if (diff < 60) return '刚刚';
  if (diff < 3600) return Math.floor(diff / 60) + 'm';
  if (diff < 86400) return Math.floor(diff / 3600) + 'h';
  return Math.floor(diff / 86400) + 'd';
};
const folderNameOf = (cwd) =>
  typeof cwd === 'string' && cwd.trim()
    ? cwd.trim().replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).at(-1) || ''
    : '';
const sessionState = (item) =>
  status(
    {
      running: '运行中',
      idle: '空闲',
      completed: '已完成',
      error: '异常',
      failed: '失败',
      pending: '等待中',
      queued: '排队中',
      stopped: '已停止',
      cancelled: '已中止',
      canceled: '已中止',
      cancelling: '正在中止',
    }[item.status] ||
      item.status ||
      '空闲',
    item.status === 'running' ? 'good' : ['failed', 'error'].includes(item.status) ? 'bad' : 'sub',
  );
export function fleetList(list) {
  if (!list.length) return empty('暂无匹配会话');
  const running = [];
  const byProject = new Map();
  const general = [];
  for (const item of list) {
    if (item.status === 'running') {
      running.push(item);
      continue;
    }
    const dir = folderNameOf(item.cwd);
    if (dir) {
      if (!byProject.has(dir)) byProject.set(dir, []);
      byProject.get(dir).push(item);
    } else {
      general.push(item);
    }
  }
  const rowHtml = (item, inProjectGroup = false) => {
    const active = s.selected?.id === item.id && s.selected?.provider === item.provider;
    const isRun = item.status === 'running';
    const subText = inProjectGroup
      ? [item.model || provider(item.provider), item.messageCount ? `${number(item.messageCount)} 条` : ''].filter(Boolean).join(' · ')
      : folderNameOf(item.cwd) || item.model || provider(item.provider);
    return `<button class="fleet-item ${isRun ? 'is-running' : ''}" data-session="${esc(item.id)}" data-provider="${esc(item.provider)}" aria-current="${active}">
      <span class="fleet-ico ${item.provider === 'antigravity' ? 'purple' : 'blue'}">${icon(item.provider, 15)}</span>
      <span class="fleet-copy">
        <b class="ellipsis">${item.pinned ? '置顶 · ' : ''}${item.starred ? '★ ' : ''}${esc(item.title || item.preview || '未命名会话')}</b>
        <small class="ellipsis">${esc(subText)}</small>
      </span>
      <span class="fleet-right">${isRun ? '<span class="fleet-spin" aria-label="运行中"></span>' : `<span class="fleet-age">${esc(shortAgo(item.updatedAt))}</span>`}</span>
    </button>`;
  };
  let html = '';
  if (running.length) {
    html += `<div class="fleet-group"><div class="fleet-ghead"><span>运行中</span><em>${running.length}</em></div>${running.map((item) => rowHtml(item, false)).join('')}</div>`;
  }
  if (byProject.size) {
    for (const [dir, items] of [...byProject.entries()].slice(0, 6)) {
      html += `<div class="fleet-group"><div class="fleet-ghead"><span class="ellipsis">${icon('folder', 12)} ${esc(dir)}</span><em>${items.length}</em></div>${items.slice(0, 8).map((item) => rowHtml(item, true)).join('')}</div>`;
    }
  }
  if (general.length) {
    html += `<div class="fleet-group"><div class="fleet-ghead"><span>最近会话</span><em>${general.length}</em></div>${general.slice(0, 30).map((item) => rowHtml(item, false)).join('')}</div>`;
  }
  return html;
}
export function sessions(list, compact = false, full = false) {
  return (
    list
      .map(
        (
          item,
        ) => `<button class="session ${compact ? 'compact' : ''}" data-session="${esc(item.id)}" data-provider="${esc(item.provider)}" aria-current="${s.selected?.id === item.id && s.selected?.provider === item.provider}">
${badge(item.provider)}<span class="grow"><b class="ellipsis">${item.pinned ? '置顶 · ' : ''}${item.starred ? '★ ' : ''}${esc(item.title || item.preview || '未命名会话')}</b>
${compact ? '' : `<small class="ellipsis">${provider(item.provider)} · ${esc(item.model || '—')} · ${number(item.messageCount)} 条消息${full ? ' · ' + tokenCount(item.tokens) + ' Tokens' : ''}</small>`}</span>
${compact ? (item.status === 'running' ? '<i class="beacon live"></i>' : '') : `${item.status === 'running' || ['failed', 'error'].includes(item.status) ? sessionState(item) : ''}<small class="time">${ago(item.updatedAt)}</small>`}</button>`,
      )
      .join('') || empty('暂无会话')
  );
}
function safeURL(value) {
  if (!/^https?:\/\/[^/\\\s]/i.test(value) || /[\s\\\x00-\x1f]/.test(value)) return '';
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {}
  return '';
}
function pairingURL(p) {
  const first = (p.urls || p.pairingUrls || p.links || [])[0];
  const raw = p.pairingUrl || p.pairUrl || p.url || first?.url || first?.pairingUrl || first;
  if (typeof raw !== 'string' || !safeURL(raw)) return '';
  const url = new URL(raw);
  if (p.token && !url.searchParams.has('token')) url.searchParams.set('token', p.token);
  return url.href;
}
export async function copyPair() {
  const p = s.pairing;
  if (p && pairingURL(p)) await copy(pairingURL(p));
}
function pairing() {
  if (!s.health.auth?.local) return '<p class="sub">在电脑本机打开设置，获取配对二维码。</p>';
  const p = s.pairing;
  if (!p) return '<small>等待本机配对信息…</small>';
  const first = (p.urls || p.pairingUrls || [])[0],
    svg = p.qrSvg || p.svg || p.qr || first?.qrSvg || p.links?.[0]?.qrSvg;
  const qr = svg?.startsWith?.('data:image/svg+xml')
    ? svg
    : typeof svg === 'string'
      ? 'data:image/svg+xml;charset=utf-8,' + enc(svg)
      : '';
  return `<div class="pairing">${qr ? `<img alt="手机配对二维码" src="${esc(qr)}">` : ''}<div class="stack"><b>扫码连接手机</b><small>使用同一局域网或 Tailscale 网络</small>${pairingURL(p) ? btn('copy-pair', 'copy', '复制配对链接', '', '复制链接') : ''}</div></div>`;
}
function machineArt() {
  return `<svg class="laptop" viewBox="0 0 220 124" aria-hidden="true">
<defs><linearGradient id="blueSky" x2=".85" y2="1"><stop stop-color="#071f71"/><stop offset=".45" stop-color="#128afa"/><stop offset=".72" stop-color="#7dd8ff"/><stop offset="1" stop-color="#4372fc"/></linearGradient>
<linearGradient id="wave" x2=".35" y2="1"><stop stop-color="#dbfeff"/><stop offset=".3" stop-color="#59cdff"/><stop offset=".65" stop-color="#1262ed"/><stop offset="1" stop-color="#15147f"/></linearGradient>
<linearGradient id="case"><stop stop-color="#858b99"/><stop offset=".12" stop-color="#dadee8"/><stop offset=".52" stop-color="#acb1be"/><stop offset=".9" stop-color="#e3e7ef"/><stop offset="1" stop-color="#797f8d"/></linearGradient>
<clipPath id="display"><rect x="34" y="9" width="152" height="95" rx="4"/></clipPath></defs>
<rect x="29" y="4" width="162" height="106" rx="8" fill="#1d1f27" stroke="#9297a3" stroke-width="1.5"/>
<g clip-path="url(#display)"><path d="M30 8H190V108H30z" fill="url(#blueSky)"/><path d="M0 80Q68 88 100 35T200 -25V120H0" fill="url(#wave)"/><path d="M10 26C78 43 92 118 200 17V110H10" fill="url(#wave)"/><path d="M6 38C80 32 94 129 210 50V140H20" fill="url(#wave)"/><path d="M35 110Q89 56 190 100V120H35" fill="url(#blueSky)"/></g>
<path d="M12 108H208Q208 115 192 115H28Q12 115 12 108" fill="url(#case)"/><path d="M92 108h36q0 3-6 3H98q-6 0-6-3" fill="#878d9c"/></svg>`;
}
function serviceStatus(item, off) {
  return status(
    item?.ready ? '已贯通' : item?.running ? '启动中' : off,
    item?.ready ? 'good' : item?.running ? 'warn' : 'sub',
  );
}
export function inspector() {
  const el = $('#inspection');
  if (!el) return;
  const tab = s.inspectorTab || 'session';
  $$('[data-insp]').forEach((t) =>
    t.setAttribute('aria-selected', String(t.dataset.insp === tab)),
  );
  const a = s.selected;
  if (tab === 'files') {
    const boxes = s.boxes.filter((b) => b.path && !b.virtual && b.type !== 'file');
    el.innerHTML = `<section class="stack"><h3>${icon('folder', 15)} 映射工作目录</h3>
      ${
        boxes.length
          ? `<div class="insp-list">${boxes
              .map(
                (b) => `<div class="insp-row"><div class="grow"><b class="ellipsis">${esc(b.name || b.path)}</b><small class="ellipsis">${esc(b.path)}</small></div>
              <div class="tools">${btn('insp-codex', 'codex', '用 Codex 在此目录新建任务', `data-cwd="${esc(b.path)}"`)}${btn('insp-open', 'open', '在资源管理器打开', `data-cwd="${esc(b.path)}"`)}</div></div>`,
              )
              .join('')}</div>`
          : empty('暂无映射目录')
      }
      ${go('desktop', '管理全部桌面盒子')}</section>`;
    return;
  }
  if (tab === 'host') {
    el.innerHTML = `<section class="stack computer"><h3>${icon('screen', 15)} 当前电脑</h3><div class="insp-host"><b data-host></b><small data-platform></small></div><div id="hardware"></div>${go('remote', '进入远程控屏')}</section>
<section class="stack"><h3>${icon('pulse', 15)} 服务连接</h3>
<div class="row meta"><span>Undef Hub</span><b>${s.connected ? '在线' : '连接中'}</b></div>
<div class="row meta"><span>外网 HTTPS 隧道</span>${serviceStatus(s.health.tunnel, '未开启')}</div>
<div class="row meta"><span>MeshCentral</span>${serviceStatus(s.health.meshcentral, '未运行')}</div>
<div class="row meta"><span>Antigravity</span>${status(s.ag?.connected ? '已连接' : s.ag?.configured ? '离线' : '未配置', s.ag?.connected ? 'good' : 'sub')}</div></section>
<section class="stack"><h3>${icon('phone', 15)} 手机配对</h3>${pairing()}</section>`;
    paintHardware();
    return;
  }
  const recentJobs = s.jobs.slice(0, 6);
  el.innerHTML = `${
    a
      ? `<section class="stack"><h3>${icon('ai', 15)} 当前会话</h3><strong class="break">${esc(a.title)}</strong>${rows([
          ['提供方', provider(a.provider)],
          ['模型', a.model],
          ['状态', a.status === 'running' ? '运行中' : '空闲'],
          ['消息数', number(a.messageCount)],
          ['Tokens', tokenCount(a.tokens)],
          ['输入 / 输出', number(a.tokens?.input) + ' / ' + number(a.tokens?.output)],
          ['缓存读取', number(a.tokens?.cacheRead)],
          ['工作目录', a.cwd || '—'],
        ])}
        ${a.cwd ? `<div class="tools wrap"><button type="button" class="action" data-act="insp-codex" data-cwd="${esc(a.cwd)}">${icon('plus', 14)} 同目录新任务</button><button type="button" class="action" data-act="insp-open" data-cwd="${esc(a.cwd)}">${icon('open', 14)} 打开目录</button></div>` : ''}</section>`
      : `<section class="stack"><h3>${icon('ai', 15)} 工作区提示</h3><small>选择左侧任意会话查看完整对话与 Token 明细，或在底部输入框直接发派新任务。</small></section>`
  }
  <section class="stack"><h3>${icon('terminal', 15)} 近期任务队列</h3>
    ${
      recentJobs.length
        ? `<div class="insp-list">${recentJobs
            .map(
              (j) => `<div class="insp-row"><div class="grow"><b class="ellipsis">${esc(j.prompt || j.id)}</b><small>${provider(j.provider)} · ${shortAgo(j.updatedAt || j.createdAt)}</small></div>${sessionState(j)}</div>`,
            )
            .join('')}</div>`
        : '<small>暂无后台任务记录</small>'
    }</section>`;
}
const memCaption = (m) => bytes(m.usedBytes ?? m.used) + ' / ' + bytes(m.totalBytes ?? m.total);
function diskList(disks = []) {
  return disks
    .map(
      (d) =>
        `<div class="disk"><div class="row"><span class="ellipsis">${esc(d.mount || d.drive || d.name || d.path || d.device || '磁盘')}</span><small>${memCaption(d)}</small></div>${bar(d.percent ?? d.usedPercent ?? (100 * (d.usedBytes ?? d.used)) / (d.totalBytes ?? d.total))}</div>`,
    )
    .join('');
}
function paintHardware() {
  if (!$('#hardware')) return;
  const m = s.metrics;
  $('[data-host]').textContent = host();
  $('[data-platform]').textContent = [m.os?.name || m.platform || m.os?.platform, m.arch]
    .filter(Boolean)
    .join(' · ');
  $('#hardware').innerHTML =
    rows([
      ['运行时间', elapsed()],
      ['CPU', pct(m.cpu?.percent)],
      ['内存', memCaption(m.memory || {})],
    ]) + diskList(m.disks?.slice(0, 2));
}
function networkCard() {
  return `<section class="bento stack network"><div class="row"><h2>${icon('pulse')} 实时网络</h2><small>最近 30 次采样</small></div><div class="rates"></div><div class="network-chart"></div><div class="row"><small>较早</small><small>现在</small></div></section>`;
}
function panelHead(title, sub, view, link) {
  return `<div class="panel-head"><h2>${title}${sub ? `<span class="panel-sub">${sub}</span>` : ''}</h2>
    ${view ? `<button class="more-link" data-view="${view}">${link} ›</button>` : ''}</div>`;
}
function overview(main) {
  main.innerHTML = `<section class="panel">
    ${panelHead('本机算力与运行态', '点击主机卡进入远程控屏与硬件监视', 'remote', '进入远程控屏')}
    <div class="ov-hero-band">
      <div class="fleet-grid" id="fleetGrid"><button class="mach-card" data-view="remote">
        <span class="mach-stage" aria-hidden="true"></span>
        <span class="mach-name ellipsis">${esc(host())}</span><span class="mach-role"></span>
        <span class="mach-metric"><span></span><small>% CPU</small></span>
        <span class="mach-bar"><i></i></span><span class="mach-foot"></span>
      </button></div>
      <div class="kpi-strip ov-kpi-hero" id="ovKpiStrip"></div>
    </div></section>
    <div class="mid-grid"><section class="panel">
      ${panelHead('实时协同流水', '<span id="ovFeedSub"></span>', 'ai', '全部会话与消息流')}
      <div class="feed-list" id="ovFeedList"></div>
    </section><div class="right-stack">
      <section class="panel">${panelHead('本机 7 日 Token 用量')}<div id="ovQuotaCard"><div class="skeleton-bars"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div></div></section>
      <section class="panel">${panelHead('守护服务与隧道状态', '', 'settings', '机房与设置')}<div id="ovServices"></div></section>
    </div></div>
    <div class="bot-grid"><section class="panel" id="ovStorageCard"></section>
    <section class="panel" id="ovAppsCard"></section></div>`;
  main.onclick = e => {
    const button = e.target.closest('[data-project]');
    if (!button) return;
    const box = s.boxes.find(b => b.id === button.dataset.project);
    if (!box) return;
    if (button.hasAttribute('data-codex')) emit('navigate', { view: 'ai', cwd: box.path });
    else {
      emit('navigate', { view: 'desktop', target: { kind: 'file', id: box.id + '/' } });
      $$('.folder').find(el => el.dataset.box === box.id)?.scrollIntoView({ block: 'center' });
    }
  };
  refreshSessionsUI();
  paintLive();
}
const shortTokens = n => n >= 1e8 ? (n / 1e8).toFixed(1) + '亿'
  : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(n);
async function paintUsage(card) {
  if (card.busy) return;
  card.busy = true;
  try {
    const { todayTokens, weekTokens, estimatedUsd, days } = await usage7d();
    const max = Math.max(1, ...days.map(day => day.tokens));
    card.innerHTML = `<div class="chart-card-body">
      <div><div class="big-stat">${shortTokens(todayTokens)}<small> 今日 Token 吞吐</small></div>
      <div class="sub-kv"><span>近 7 日累计 <b>${shortTokens(weekTokens)} Token</b></span>
      <span title="按每百万 Token 1 美元估算，实际费用以账单为准">今日等效折算 <b>$${estimatedUsd.toFixed(2)}</b></span></div></div>
      <div class="day-bars">${days.map((day, i) => `
        <div class="db-col ${i === 6 ? 'is-today' : ''}" title="${esc(day.date)} · ${number(day.tokens)} Token · ${number(day.sessions)} 个会话">
          <span class="db-val">${shortTokens(day.tokens)}</span>
          <div class="db-track"><div class="db-fill" style="height:${day.tokens ? Math.max(10, Math.round(day.tokens / max * 100)) : 4}%;opacity:${day.tokens ? 1 : 0.22}"></div></div>
          <span class="db-lbl">${esc(day.label)}</span></div>`).join('')}</div></div>`;
  } catch {
    card.textContent = '用量暂不可用';
  } finally { card.busy = false; }
}
function paintFeed() {
  const items = [...s.sessions].sort((a, b) =>
    Number(b.status === 'running') - Number(a.status === 'running') || Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  $('#ovFeedList').innerHTML = items.slice(0, 6).map(item => {
    const active = item.status === 'running';
    const project = item.cwd?.split(/[\\/]/).filter(Boolean).at(-1) || item.project || item.model;
    return `<button class="feed-item is-click" data-session="${esc(item.id)}" data-provider="${esc(item.provider)}">
      <span class="tag ${active ? 'is-run' : ''}">${active ? '运行中' : '近期'}</span>
      <span><span class="feed-title">${esc(item.title || item.preview || '未命名会话')}</span>
      <span class="feed-meta">${esc([provider(item.provider), host(), project].filter(Boolean).join(' · '))}</span></span>
      <span class="feed-time">${ago(item.updatedAt)}</span></button>`;
  }).join('') || empty('暂无会话');
  paintUsage($('#ovQuotaCard'));
}
function paintProjects() {
  const el = $('#ovAppsCard');
  if (el.boxes === s.boxes) return;
  el.boxes = s.boxes;
  const boxes = s.boxes.filter(box => box.path && !box.virtual && box.type !== 'file');
  el.innerHTML = panelHead('工作区项目直达', '', 'desktop', '全部 ' + boxes.length + ' 个项目') +
    (boxes.length ? `<div class="app-grid">${boxes.slice(0, 4).map(box => `
    <div class="app-tile"><button data-project="${esc(box.id)}" title="${esc(box.path)}">
      <b class="ellipsis">${esc(box.name || box.path)}</b><span class="app-arrow">›</span></button>
      <button data-project="${esc(box.id)}" data-codex>用 Codex 在此目录工作</button></div>`).join('')}</div>`
    : go('desktop', '添加文件夹映射'));
}
function paintStorage(disks = []) {
  const total = disks.reduce((n, d) => n + d.total, 0);
  const used = disks.reduce((n, d) => n + d.used, 0);
  const color = i => ['var(--accent)', '#5856d6', '#32ade6', '#ff9500'][i % 4];
  const sub = total ? `已用 ${bytes(used)} · 可用 ${bytes(total - used)} / 共 ${bytes(total)}` : '';
  const card = $('#ovStorageCard');
  const key = JSON.stringify(disks);
  if (card.disks === key) return;
  card.disks = key;
  card.innerHTML = panelHead('存储空间与硬件总览', sub, 'remote', '硬件详情') +
    (total ? `<div class="storage-bar">${disks.map((d, i) =>
      `<i style="width:${100 * d.used / total}%;background:${color(i)}"></i>`).join('')}</div>
    <div class="vol-grid">${disks.map((d, i) => `<div class="vol-item">
      <span class="vol-left"><i class="vol-dot" style="background:${color(i)}"></i>${esc(d.name)}</span>
      <span class="vol-right">${pct(d.percent)} · 剩 ${bytes(d.free)}</span></div>`).join('')}</div>`
      : '<small>等待磁盘采样…</small>');
}
function paintCockpit() {
  const { ai = {}, codexReady, tunnel, meshcentral } = s.summary;
  const services = [['外网隧道', tunnel?.ready], ['MeshCentral', meshcentral?.ready],
    ['Codex CLI', codexReady], ['Antigravity', s.ag?.connected]];
  const on = services.filter(([, ready]) => ready).length;
  const active = ai.active ?? s.sessions.filter(item => item.status === 'running').length;
  const pulse = $('#topPulse');
  if (pulse) pulse.textContent = s.connected === false ? '重新连接中…'
    : `1 台在线 · ${on} 项服务 · ${active} 活跃`;
  const fleetStat = $('#fleet-stat');
  if (fleetStat) {
    const cpuP = s.metrics?.cpu?.percent;
    fleetStat.textContent = cpuP != null ? `CPU ${Math.round(cpuP)}%` : '';
  }
  if (!$('#fleetGrid')) return;
  const { cpu, memory, network } = s.metrics;
  $('.mach-name').textContent = host();
  $('.mach-role').textContent = `↓ ${speed(network?.rxBps)} · ↑ ${speed(network?.txBps)}`;
  $('.mach-metric span').textContent = number(cpu?.percent);
  $('.mach-bar i').style.width = Math.min(100, Math.max(0, cpu?.percent || 0)) + '%';
  const memUsed = bytes(memory?.used ?? memory?.usedBytes);
  const memTotal = bytes(memory?.total ?? memory?.totalBytes);
  const memPct = memory?.percent != null ? ` (${Math.round(memory.percent)}%)` : '';
  $('.mach-foot').textContent = `内存 ${memUsed} / ${memTotal}${memPct} · ${on}/4 服务在岗`;
  const recent = s.sessions.filter(item => Date.now() - Date.parse(item.updatedAt) < 86400000).length;
  $('#ovFeedSub').textContent = `${active} 个会话正在执行 · 24h 流转 ${recent} 个`;
  const jobs = s.jobs.filter(job => job.status === 'running').length;
  const boxCount = s.summary.deskboxCount ?? s.boxes.length;
  $('#ovKpiStrip').innerHTML = [['活跃会话', active, '/ ' + recent], ['在岗服务', on, '/ 4 项'],
    ['桌面盒子', boxCount, '个'], ['运行中任务', Math.max(jobs, ai.runningJobs || 0), '项']]
    .map(([title, value, unit]) => `<div class="kpi-cell"><span>${title}</span><b>${value}<small>${unit}</small></b></div>`).join('');
  $('#ovServices').innerHTML = `<div class="big-stat">${on}<small> / 4 在岗</small></div>
    <div class="sub-kv service-list">${services.map(([name, ready]) =>
      `<span class="svc-row ${ready ? 'is-ok' : 'is-off'}"><span>${name}</span><b>${ready ? '在岗' : '离线'}</b></span>`).join('')}</div>`;
  paintStorage(s.metrics.disks);
  paintProjects();
}
export function paintLive() {
  paintIsland();
  connectionBadge();
  paintHardware();
  paintCockpit();
  const m = s.metrics, network = m.network || {};
  if ($('.network-chart')) {
    $('.network .rates').innerHTML =
      `<span>下载 <b>${speed(network.rxBps)}</b></span><span>上传 <b>${speed(network.txBps)}</b></span>`;
    $('.network-chart').innerHTML = chart(true);
  }
  if ($('#telemetry')) telemetry(m);
  if ($('#composer #folders')) refreshFolders();
}
export function refreshSessionsUI() {
  if ($('#ovFeedList')) paintFeed();
  const q = $('#filter-ai')?.value.toLowerCase() || '';
  if ($('#all-sessions'))
    $('#all-sessions').innerHTML = sessions(
      s.sessions.filter((a) =>
        [a.title, a.provider, a.model, a.preview].join(' ').toLowerCase().includes(q),
      ),
      false,
      true,
    );
  connectionBadge();
}
function connectionBadge() {
  const el = $('#connection');
  const online = !!s.ag?.connected;
  if (!el || el.dataset.online === String(online)) return;
  el.dataset.online = online;
  el.hidden = online;
  el.innerHTML = online
    ? ''
    : `<span>Antigravity 只读模式（未连接实时发送）</span><button type="button" class="link" data-view="settings" data-target="config">配置</button>`;
}

function node(tag, text) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  return el;
}
function inline(parent, line) {
  const tokens =
    /\x60([^\x60]+)\x60|\*\*([^*]+)\*\*|\[([^\[\]]+)\]\(([^()\s]+)\)|(https?:\/\/[^\s<>"'\x60]+)/gi;
  let offset = 0;
  for (const match of line.matchAll(tokens)) {
    const [raw, code, bold, label, url, bare] = match;
    parent.append(line.slice(offset, match.index));
    offset = match.index + raw.length;
    if (code) parent.append(node('code', code));
    else if (bold) {
      const strong = node('strong');
      inline(strong, bold);
      parent.append(strong);
    } else {
      const value = url || bare.replace(/[.,!?，。！？、；）)]+$/u, '');
      const href = safeURL(value);
      if (!href) {
        parent.append(raw);
        continue;
      }
      const link = node('a', label || value);
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      parent.append(link);
      if (bare) parent.append(bare.slice(value.length));
    }
  }
  parent.append(line.slice(offset));
}
function codeCard(language, source) {
  const card = node('div'),
    head = node('div'),
    button = node('button', '复制代码'),
    pre = node('pre');
  card.className = 'code-card';
  head.className = 'row';
  button.type = 'button';
  let timer;
  button.onclick = async () => {
    try {
      if ((await copy(source)) !== undefined) return;
      button.textContent = '已复制';
      clearTimeout(timer);
      timer = setTimeout(() => (button.textContent = '复制代码'), 1600);
    } catch (err) {
      report(err);
    }
  };
  head.append(node('span', language || 'text'), button);
  pre.append(node('code', source));
  card.append(head, pre);
  return card;
}
export function renderMarkdown(text) {
  const out = document.createDocumentFragment(),
    lines = String(text ?? '').split(/\r\n?|\n/);
  let list, paragraph;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i],
      fence = line.match(/^ {0,3}\x60{3}([^\x60]*)$/),
      heading = line.match(/^ {0,3}(#{1,3})\s+(.+)$/),
      item = line.match(/^\s*(?:[-*+] |(\d+)[.)]\s+)(.*)$/);
    if (!item) list = null;
    if (fence || heading || item || !line.trim()) paragraph = null;
    if (fence) {
      const start = ++i;
      while (i < lines.length && !/^ {0,3}\x60{3,}\s*$/.test(lines[i])) i++;
      out.append(codeCard(fence[1].trim(), lines.slice(start, i).join('\n')));
    } else if (heading) {
      const title = node('h' + heading[1].length);
      inline(title, heading[2]);
      out.append(title);
    } else if (item) {
      const tag = item[1] ? 'ol' : 'ul';
      if (list?.localName !== tag) {
        list = node(tag);
        if (item[1]) list.start = Number(item[1]);
        out.append(list);
      }
      const li = node('li');
      inline(li, item[2]);
      list.append(li);
    } else if (line.trim()) {
      if (!paragraph) {
        paragraph = node('p');
        out.append(paragraph);
      } else paragraph.append('\n');
      inline(paragraph, line);
    }
  }
  return out;
}
function fold(parent, name, data) {
  if (!data) return;
  const details = node('details');
  details.append(
    node('summary', name),
    node('pre', typeof data === 'string' ? data : JSON.stringify(data, null, 2)),
  );
  parent.append(details);
}
function conversation(a) {
  const container = $('#conversation'),
    timeline = node('div');
  timeline.className = 'timeline';
  const dir = folderNameOf(a.cwd);
  container.innerHTML = `<div class="thread-head">
    <div class="thread-title-wrap">
      <span class="thread-badge ${a.provider === 'antigravity' ? 'purple' : 'blue'}">${icon(a.provider, 16)}</span>
      <div class="grow">
        <h2 class="ellipsis">${esc(a.title)}</h2>
        <div class="thread-meta">
          <span>${provider(a.provider)}</span>
          <span>${esc(a.model || '—')}</span>
          ${dir ? `<span>${esc(dir)}</span>` : ''}
          <span class="meta-desktop-only">${number(a.messageCount)} 条消息</span>
          <span class="meta-desktop-only">${tokenCount(a.tokens)} Tokens</span>
          <span class="meta-desktop-only">${ago(a.updatedAt)}</span>
        </div>
      </div>
    </div>
    <div class="tools">
      ${a.status === 'running' ? status('运行中', 'good') : ''}
      ${
        a.provider === 'antigravity'
          ? ['pinned', 'starred']
              .map((prop, i) =>
                btn(
                  'annotate',
                  i ? 'star' : 'pin',
                  (a[prop] ? '取消' : '') + (i ? '星标' : '置顶'),
                  `data-prop="${prop}" aria-pressed="${!!a[prop]}"`,
                ),
              )
              .join('')
          : ''
      }
    </div>
  </div>`;
  for (const m of a.messages || []) {
    if (['event', 'tool'].includes(m.role)) {
      fold(
        timeline,
        m.name || m.toolName || (m.role === 'tool' ? '工具调用' : '会话事件'),
        m.content || m,
      );
      continue;
    }
    const article = node('article'),
      body = node('div');
    const hasProse = Boolean(String(m.content ?? m.error ?? '').trim());
    article.className =
      (m.role === 'user' ? 'user' : m.role === 'error' ? 'bad' : 'assistant') +
      (!hasProse && m.role !== 'user' ? ' is-tool-only' : '');
    if (m.role !== 'user') {
      const head = node('div');
      head.className = 'msg-head';
      head.innerHTML = `<span class="msg-who">${provider(a.provider)}</span><span class="msg-time">${esc(ago(m.timestamp || m.createdAt))}</span>`;
      article.append(head);
    }
    fold(article, '思考过程', m.thinking);
    if (m.toolCalls?.length)
      fold(article, '工具调用 · ' + m.toolCalls.map((t) => t.name).join('、'), m.toolCalls);
    body.className = 'message';
    body.append(renderMarkdown(m.content ?? m.error));
    article.append(body);
    if (m.role !== 'user' && (m.content || m.error)) {
      const foot = node('div');
      foot.className = 'msg-foot';
      const copyBtn = node('button', '复制');
      copyBtn.type = 'button';
      copyBtn.className = 'msg-act';
      copyBtn.onclick = () => copy(String(m.content ?? m.error ?? ''));
      foot.append(copyBtn);
      article.append(foot);
    }
    timeline.append(article);
  }
  if (!timeline.childElementCount) timeline.innerHTML = empty('暂无消息，在下方输入开始对话');
  container.append(timeline);
}
export async function refreshConversation() {
  const a = s.selected;
  if (!a || !$('#conversation')) return;
  const detail = await api('ai/sessions/' + enc(a.provider) + '/' + enc(a.id));
  if (s.selected !== a || !$('#conversation')) return;
  const old = $('.timeline');
  if (!old) {
    s.selected = detail;
    conversation(detail);
    inspector();
    return;
  }
  const bottom = old.scrollHeight - old.scrollTop - old.clientHeight < 30,
    scroll = old.scrollTop,
    expanded = $$('details', old).map((d) => d.open);
  s.selected = detail;
  conversation(detail);
  $$('.timeline details').forEach((d, i) => (d.open = !!expanded[i]));
  const timeline = $('.timeline');
  timeline.scrollTop = bottom ? timeline.scrollHeight : scroll;
  inspector();
}
const cancelling = new Set();
const active = (job) => ['running', 'pending', 'queued'].includes(job.status);
async function stopJob(job) {
  if (!active(job) || cancelling.has(job.id)) return;
  cancelling.add(job.id);
  jobsUI();
  try {
    const result = await cancelJob(job.id);
    if (result?.error) throw new Error(result.error);
    const current = s.jobs.find((j) => j.id === job.id),
      update = result?.job ?? result;
    if (current && active(current)) {
      if (update?.id === job.id) Object.assign(current, update);
      if (active(current))
        current.status = update?.status && !active(update) ? update.status : 'cancelling';
    }
    toast('中止请求已提交');
    emit('sessions');
  } catch (err) {
    report(err);
  } finally {
    cancelling.delete(job.id);
    jobsUI();
  }
}
export function jobsUI() {
  const el = $('#jobs');
  if (!el) return;
  const currentJob =
    (s.selected &&
      s.jobs.find(
        (j) =>
          active(j) &&
          j.provider === s.selected.provider &&
          (j.sessionId === s.selected.id || j.conversationId === s.selected.id),
      )) ||
    s.jobs.find((j) => String(j.id) === String(s.focusJob)) ||
    s.jobs.find(active);
  if (!currentJob || (!active(currentJob) && String(currentJob.id) !== String(s.focusJob))) {
    el.replaceChildren();
    return;
  }
  const busy = cancelling.has(currentJob.id);
  const tail = String(currentJob.output || currentJob.error || '')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .at(-1) || currentJob.prompt || '正在执行…';
  el.innerHTML = `<details class="job-drawer" ${active(currentJob) ? '' : 'open'}>
    <summary class="job-bar">
      <span class="job-bar-left">${active(currentJob) ? '<span class="fleet-spin"></span>' : icon('terminal', 14)}
      <b>${provider(currentJob.provider)}</b>
      <span class="ellipsis job-tail">${esc(tail)}</span></span>
      <span class="tools">
        ${sessionState(currentJob)}
        ${active(currentJob) ? `<button class="stop-job" type="button" ${busy ? 'disabled' : ''}>${busy ? '中止中…' : '中止'}</button>` : ''}
      </span>
    </summary>
    <div class="job-body">
      <select aria-label="任务记录">${s.jobs.map((j) => `<option value="${esc(j.id)}" ${j === currentJob ? 'selected' : ''}>${provider(j.provider)} · ${esc(j.prompt || j.id)}</option>`).join('')}</select>
      <pre class="console">${esc(currentJob.output)}<span>${esc(currentJob.error)}</span>${currentJob.exitCode != null ? '\nexitCode ' + number(currentJob.exitCode) : ''}</pre>
    </div>
  </details>`;
  const stop = $('.stop-job', el);
  if (stop)
    stop.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      stopJob(currentJob);
    };
  $('select', el).onchange = (e) => {
    s.focusJob = e.target.value;
    jobsUI();
  };
  const log = $('pre', el);
  if (log) log.scrollTop = log.scrollHeight;
}
function refreshFolders() {
  const folders = $('#folders');
  if (!folders || folders.boxes === s.boxes) return;
  folders.boxes = s.boxes;
  folders.innerHTML = s.boxes
    .filter(
      (box) => typeof box.path === 'string' && box.path.trim() && !box.virtual && box.type !== 'file',
    )
    .map(
      (box) =>
        `<button type="button" title="${esc(box.path)}" data-folder="${esc(box.path)}">${icon('folder', 14)}<span class="ellipsis">${esc(box.name || box.path)}</span></button>`,
    )
    .join('');
  if ($('#paths')) $('#paths').innerHTML = cwdOptions();
}
function ai(main, { cwd, draft }) {
  const a = s.selected;
  const activeKey = a ? a.provider + ':' + a.id : '';
  const tabsHtml = (s.openTabs || [])
    .map(
      (t) => `<div class="ai-tab ${t.key === activeKey ? 'is-active' : ''}">
      <button type="button" class="ai-tab-btn" data-session="${esc(t.id)}" data-provider="${esc(t.provider)}" title="${esc(t.title)}">
        <span class="${t.provider === 'antigravity' ? 'purple' : 'blue'}">${icon(t.provider, 13)}</span>
        <span class="ellipsis">${esc(t.title)}</span>
        ${t.status === 'running' ? '<span class="fleet-spin"></span>' : ''}
      </button>
      <button type="button" class="ai-tab-close" data-close-tab="${esc(t.key)}" aria-label="关闭标签">×</button>
    </div>`,
    )
    .join('');
  const quickStarters = ['汇报当前进度', '运行测试并总结', '清理并提交变更'];
  main.innerHTML = `<div class="ai-shell">
    <div class="ai-tabbar">
      <div class="ai-tabs" role="tablist" aria-label="已打开的会话">
        ${tabsHtml}
        <button type="button" class="ai-tab-new ${!a ? 'is-active' : ''}" data-act="new" title="新建 AI 任务">${icon('plus', 14)}<span>新建任务</span></button>
      </div>
      <div id="connection" class="ag-inline" hidden></div>
    </div>
    <div class="ai-stage">
      ${
        a
          ? '<div class="ai-thread" id="conversation"></div>'
          : `<div class="ai-welcome">
              <div class="welcome-mark"><img src="/icon.png" alt="Undef"></div>
              <h2>分派新任务</h2>
              <p>选择目标工作目录，向本机 Codex 或 Antigravity 下发任务；所有进度实时同步到手机与灵动岛。</p>
              <div class="chips welcome-prompts">${quickStarters.map((t) => `<button type="button" data-prompt>${t}</button>`).join('')}</div>
            </div>`
      }
    </div>
    <div class="ai-dock">
      <section id="jobs"></section>
      <form class="composer-box" id="composer">
        <div class="composer-extra" id="composer-extra" ${cwd ? '' : 'hidden'}>
          <div class="composer-cwd-row">
            <input name="cwd" placeholder="输入或选择工作目录（可选）" list="paths" value="${esc(cwd || a?.cwd)}">
            <datalist id="paths"></datalist>
          </div>
          <div id="folders" class="chips" aria-label="工作目录"></div>
          <div class="chips" aria-label="常用提示词">${quickStarters.map((t) => `<button type="button" data-prompt>${t}</button>`).join('')}</div>
        </div>
        <textarea name="prompt" required rows="2" placeholder="输入消息或分派任务…"></textarea>
        <div class="composer-bar">
          <div class="composer-left">
            <button type="button" class="comp-pill" id="toggle-extra" aria-expanded="${Boolean(cwd)}" title="工作目录与快捷模板">${icon('plus', 14)}<span id="cwd-label">${esc(folderNameOf(cwd || a?.cwd) || '目录与模板')}</span></button>
            <select class="comp-select" aria-label="发送方式" name="mode">${a?.provider === 'codex' ? '<option value="queue">Codex · queue</option><option value="exec">Codex · exec</option>' : ''}
              <option value="new">Codex · 新任务</option>
              <option value="ag" ${a?.provider === 'antigravity' ? 'selected' : ''}>Antigravity${a?.provider === 'antigravity' ? ' · 继续' : ' · 新建'}</option>
            </select>
            <select class="comp-select" aria-label="Antigravity 模型" name="model" ${a?.provider === 'antigravity' ? '' : 'hidden'}>${(s.aiModels?.antigravity || [{ id: '', label: 'Antigravity 默认模型' }]).map((m) => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('')}</select>
          </div>
          <div class="composer-right">
            <span class="comp-hint">Ctrl + ↵</span>
            <button class="comp-send primary" type="submit" aria-label="发送">${icon('send', 16)}<span>发送</span></button>
          </div>
        </div>
      </form>
    </div>
  </div>`;
  if (a) {
    conversation(a);
    const tl = $('.timeline');
    if (tl) tl.scrollTop = tl.scrollHeight;
  }
  refreshFolders();
  connectionBadge();
  jobsUI();
  const form = $('#composer'),
    { mode, model: modelField, cwd: field, prompt } = form.elements,
    submit = $('.primary', form),
    extra = $('#composer-extra'),
    toggleExtra = $('#toggle-extra'),
    cwdLabel = $('#cwd-label');
  const syncCwdLabel = () => {
    cwdLabel.textContent = folderNameOf(field.value) || '目录与模板';
  };
  field.oninput = syncCwdLabel;
  toggleExtra.onclick = () => {
    extra.hidden = !extra.hidden;
    toggleExtra.setAttribute('aria-expanded', String(!extra.hidden));
  };
  mode.onchange = () => {
    const isAg = mode.value === 'ag';
    if (modelField) modelField.hidden = !isAg;
  };
  mode.onchange();
  if (draft) prompt.value = draft;
  if (cwd || draft) prompt.focus();
  prompt.onkeydown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.isComposing) form.requestSubmit();
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!prompt.value.trim() || submit.disabled) return;
    const body = { provider: mode.value === 'ag' ? 'antigravity' : 'codex', prompt: prompt.value };
    if (field.value) body.cwd = field.value;
    if (body.provider === 'antigravity' && a?.provider === 'antigravity') body.conversationId = a.id;
    if (body.provider === 'antigravity' && modelField?.value) body.model = modelField.value;
    if (['queue', 'exec'].includes(mode.value))
      Object.assign(body, { sessionId: a.id, mode: mode.value });
    submit.disabled = true;
    try {
      await send(body);
      if (prompt.value === body.prompt) prompt.value = '';
    } catch (err) {
      report(err);
    } finally {
      submit.disabled = false;
    }
  };
  main.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-prompt')) {
      prompt.value = b.textContent;
      prompt.focus();
    }
    if (b.dataset.folder) {
      field.value = b.dataset.folder;
      syncCwdLabel();
      prompt.focus();
    }
    if (b.dataset.act === 'new') emit('navigate', { view: 'ai', fresh: true });
    if (b.dataset.act === 'annotate') {
      const prop = b.dataset.prop,
        value = !s.selected[prop];
      b.disabled = true;
      try {
        await patchAntigravityMeta(a.id, { [prop]: value });
        if (form.isConnected) {
          s.selected[prop] = value;
          const toggle = $(`[data-prop="${prop}"]`, main);
          toggle.setAttribute('aria-pressed', String(value));
          toggle.title = (value ? '取消' : '') + (prop === 'pinned' ? '置顶' : '星标');
          toggle.setAttribute('aria-label', toggle.title);
        }
        emit('sessions');
      } catch (err) {
        report(err);
      } finally {
        b.disabled = false;
      }
    }
  };
}

const services = {
  meshcentral: 'MeshCentral',
  quickdesk: 'QuickDesk',
  farfield: 'Farfield',
  porta: 'Porta',
  glances: 'Glances',
  ttyd: 'ttyd',
};
const sidecarKeys = {
  meshcentral: 'meshCentralUrl',
  quickdesk: 'quickDeskUrl',
  farfield: 'farfieldUrl',
  porta: 'portaUrl',
  glances: 'glancesUrl',
  ttyd: 'ttydUrl',
};
const serviceId = (item) => String(item.id || item.key || item.service || item.name).toLowerCase();
const actionNames = { mute: 'volume_mute', play: 'media_play_pause', skip: 'media_next', lock: 'lock' };
function telemetry(m) {
  const cpu = m.cpu || {},
    memory = m.memory || {},
    gpu = [m.gpu || m.gpus].flat().filter(Boolean);
  $('#telemetry').innerHTML =
    `<section class="bento stack"><div class="row"><h2>${icon('cpu')} CPU · ${pct(cpu.percent)}</h2><small>${esc(m.source || '等待数据')}</small></div>
<small>${esc(cpu.model)} · ${number(cpu.cores ?? cpu.logicalCores ?? cpu.count)} 核</small>
<div class="rates"><span>CPU ${pct(cpu.percent)}</span><span>内存 ${pct(memory.percent)}</span></div>${chart()}</section>
<section class="bento stack"><h2>${icon('disk')} 内存与磁盘</h2><div class="row">内存<small>${memCaption(memory)}</small></div>${bar(memory.percent)}${diskList(m.disks)}
${gpu.map((g) => `<small>${esc(g.name || g.model || g)} ${pct(g.percent ?? g.utilization)}</small>`).join('')}</section>`;
  $('#processes').innerHTML =
    `<table><thead><tr><th>进程</th><th>PID</th><th>CPU</th><th>内存</th></tr></thead><tbody>${(m.topProcesses || []).map((p) => `<tr><td>${esc(p.name || p.command)}</td><td>${number(p.pid)}</td><td>${pct(p.cpuPercent ?? p.cpu)}</td><td>${bytes(p.memoryBytes ?? p.rssBytes ?? p.memory ?? p.rss)}</td></tr>`).join('')}</tbody></table>`;
}
let cleanup = () => {};
function bindGestures(shot, pad, input) {
  let start,
    tap,
    tapTimer,
    point,
    moveTimer,
    last = -Infinity,
    dx = 0,
    dy = 0;
  function coords(e) {
    const box = $('img', shot)?.getBoundingClientRect();
    if (!box?.width || !box.height) return;
    const clamp = (n) => Math.max(0, Math.min(1, n));
    return {
      x: clamp((e.clientX - box.left) / box.width),
      y: clamp((e.clientY - box.top) / box.height),
    };
  }
  const distance = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  shot.onpointerdown = (e) => {
    if (e.button !== 0 || start) return;
    const pos = coords(e);
    if (!pos) return;
    shot.setPointerCapture(e.pointerId);
    start = { pos, event: e, drag: false };
  };
  shot.onpointermove = (e) => {
    if (start?.event.pointerId === e.pointerId && distance(start.event, e) > 14) start.drag = true;
  };
  shot.onlostpointercapture = shot.onpointercancel = (e) => {
    if (start?.event.pointerId === e.pointerId) start = null;
  };
  function single() {
    if (tap) input({ type: 'click', ...tap.pos });
    tap = null;
    clearTimeout(tapTimer);
  }
  shot.onpointerup = (e) => {
    if (start?.event.pointerId !== e.pointerId) return;
    const from = start,
      pos = coords(e);
    start = null;
    if (!pos) return;
    if (from.drag || distance(from.event, e) > 14) {
      single();
      input({ type: 'drag', ...from.pos, x2: pos.x, y2: pos.y });
      return;
    }
    if (tap && distance(tap.event, e) <= 14) {
      clearTimeout(tapTimer);
      tap = null;
      input({ type: 'double_click', ...pos });
    } else {
      single();
      tap = { event: e, pos };
      tapTimer = setTimeout(single, 300);
    }
  };
  shot.oncontextmenu = (e) => {
    e.preventDefault();
    start = null;
    const pos = coords(e);
    if (pos) input({ type: 'right_click', ...pos });
  };
  // Accumulate fractional motion between packets, including the trailing movement.
  function flush() {
    moveTimer = null;
    const x = Math.round(dx),
      y = Math.round(dy);
    if (!x && !y) return;
    dx -= x;
    dy -= y;
    last = performance.now();
    input({ type: 'move_rel', dx: x, dy: y });
  }
  pad.onpointerdown = (e) => {
    if (point || e.button !== 0) return;
    pad.setPointerCapture(e.pointerId);
    point = e;
  };
  pad.onpointermove = (e) => {
    if (point?.pointerId !== e.pointerId) return;
    dx += e.clientX - point.clientX;
    dy += e.clientY - point.clientY;
    point = e;
    if (moveTimer == null)
      moveTimer = setTimeout(flush, Math.max(0, Math.ceil(45 - (performance.now() - last))));
  };
  pad.onpointerup = (e) => {
    pad.onpointermove(e);
    if (point?.pointerId === e.pointerId) point = null;
  };
  pad.onlostpointercapture = pad.onpointercancel = (e) => {
    if (point?.pointerId === e.pointerId) point = null;
  };
  pad.oncontextmenu = (e) => e.preventDefault();
  return () => {
    clearTimeout(tapTimer);
    clearTimeout(moveTimer);
    tap = start = point = moveTimer = null;
    dx = dy = 0;
  };
}
function screenControls() {
  const shot = $('#shot'),
    mode = $('#screen-mode'),
    fps = $('#fps'),
    pause = $('#pause'),
    badgeEl = $('#stream-state'),
    panel = $('#touch-panel'),
    switchPad = $('#pad-toggle');
  const life = new AbortController(),
    options = { signal: life.signal };
  let paused = false,
    img,
    timer,
    refreshTimer,
    request,
    blobUrl,
    watchdog;
  const live = () => mode.value === 'stream';
  const indicate = (label, good = false) => {
    badgeEl.textContent = label;
    badgeEl.classList.toggle('good', good);
  };
  function disconnect() {
    clearInterval(timer);
    clearTimeout(refreshTimer);
    clearTimeout(watchdog);
    resetGestures();
    request?.abort();
    request = null;
    if (img) {
      img.onload = img.onerror = null;
      img.src = '';
      img.remove();
      img = null;
    }
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = null;
  }
  async function capture() {
    if (request || !img || live() || paused || document.hidden || life.signal.aborted) return;
    const controller = new AbortController();
    request = controller;
    try {
      const url = remoteScreenshotUrl({ maxWidth: 1280, quality: 65 });
      const blob = await api(url.slice('/api/'.length), 'GET', undefined, {
        image: true,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const previous = blobUrl;
      blobUrl = URL.createObjectURL(blob);
      img.src = blobUrl;
      if (previous) URL.revokeObjectURL(previous);
    } catch (err) {
      if (!controller.signal.aborted) fail(err.message);
    } finally {
      if (request === controller) request = null;
    }
  }
  function fail(message) {
    if (live()) {
      mode.value = 'snapshot';
      toast('实时流不可用，已切换为省流快照');
    } else {
      paused = true;
      toast(message);
    }
    start();
  }
  function start() {
    disconnect();
    fps.hidden = !live();
    pause.textContent = paused ? '继续' : '暂停';
    if (paused || document.hidden || life.signal.aborted) {
      indicate('已暂停');
      shot.textContent = '画面已暂停';
      return;
    }
    indicate('连接中');
    img = new Image();
    img.alt = '电脑屏幕';
    img.draggable = false;
    shot.replaceChildren(img);
    img.onload = () => {
      clearTimeout(watchdog);
      indicate(live() ? `实时 · ${fps.value} FPS` : '快照 · 1.5 秒', live());
    };
    img.onerror = () => fail('无法读取画面，请重试');
    if (live()) {
      img.src = remoteStreamUrl({ fps: fps.value });
      watchdog = setTimeout(() => {
        if (!img.naturalWidth) fail('连接超时');
        else img.onload?.();
      }, 10000);
    } else {
      capture();
      timer = setInterval(capture, 1500);
    }
  }
  async function input(body) {
    try {
      await api('remote/input', 'POST', body, options);
      if (!live() && !paused && !life.signal.aborted && body.type !== 'move_rel') {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(capture, 280);
      }
      return true;
    } catch (err) {
      report(err);
      return false;
    }
  }
  const resetGestures = bindGestures(shot, $('#touchpad'), input);
  mode.onchange = fps.onchange = () => {
    paused = false;
    start();
  };
  pause.onclick = () => {
    paused = !paused;
    start();
  };
  $('#refresh-screen').onclick = () => {
    if (live() || paused) {
      paused = false;
      start();
    } else capture();
  };
  switchPad.onclick = () => {
    panel.hidden = !panel.hidden;
    switchPad.setAttribute('aria-pressed', String(!panel.hidden));
    resetGestures();
  };
  $('#type-text').onsubmit = async (e) => {
    e.preventDefault();
    const field = e.target.elements.text,
      text = field.value;
    if (text && (await input({ type: 'text', text }))) {
      if (field.value === text) field.value = '';
      toast('已键入电脑');
    }
  };
  document.addEventListener('visibilitychange', start, options);
  window.addEventListener('pagehide', disconnect, options);
  window.addEventListener(
    'pageshow',
    (e) => {
      if (e.persisted) start();
    },
    options,
  );
  cleanup = () => {
    life.abort();
    disconnect();
  };
  start();
  return input;
}
function remote(main) {
  const keys = [
    'Win',
    'Win+D',
    'Alt+Tab',
    'Esc',
    'Enter',
    'Backspace',
    'Ctrl+C',
    'Ctrl+V',
    'Ctrl+Z',
    'Ctrl+S',
    'Up',
    'Down',
    'Left',
    'Right',
  ];
  const arrows = { Up: '↑', Down: '↓', Left: '←', Right: '→' };
  const wheel = `<button class="action" data-act="scroll" data-delta="360">滚轮 ↑</button><button class="action" data-act="scroll" data-delta="-360">滚轮 ↓</button>`;
  main.innerHTML = `<section class="bento stack" id="screen-controls"><div class="row wrap"><h2>${icon('screen')} 实时交互控屏</h2><span id="stream-state" class="status-pill" role="status"></span></div>
<div class="tools wrap"><select id="screen-mode" aria-label="画面模式"><option value="stream">实时流 (MJPEG)</option><option value="snapshot">省流快照</option></select>
<select id="fps" aria-label="帧率">${[4, 6, 8, 12].map((n) => `<option value="${n}" ${n === 6 ? 'selected' : ''}>${n} FPS</option>`).join('')}</select>
<button class="action" id="pause">暂停</button><button class="action" id="refresh-screen">${icon('refresh', 15)}刷新画面</button>
<button class="action" id="pad-toggle" aria-controls="touch-panel" aria-pressed="false">虚拟触控板</button></div>
<div id="shot"></div><small>轻点选择，双击打开，按住滑动可拖拽。长按或使用触控板发送右键。</small>
<div id="touch-panel" class="stack" hidden><div id="touchpad">滑动移动指针</div><div class="tools wrap">
${['click', 'double_click', 'right_click'].map((type, i) => `<button class="action" data-act="mouse" data-type="${type}">${['左键', '双击', '右键'][i]}</button>`).join('')}${wheel}</div></div>
<div class="tools wrap keys">${keys.map((key) => `<button type="button" class="action" data-act="key" data-key="${key}">${arrows[key] || key}</button>`).join('')}${wheel}</div>
<form id="type-text" class="row"><input name="text" required placeholder="向电脑当前窗口输入文字…" autocomplete="off"><button class="action">发送输入</button></form>
<div class="tools wrap">${['静音', '播放 / 暂停', '下一曲', '锁屏'].map((label, i) => btn('control', Object.keys(actionNames)[i], label, `data-command="${Object.values(actionNames)[i]}"`, label)).join('')}</div></section>
<div class="grid" id="telemetry"></div><div class="grid">${networkCard()}<section class="bento stack"><h2>高占用进程</h2><div id="processes"></div></section></div>
<form id="exec" class="bento stack"><h2>${icon('terminal')} Web 终端</h2><input name="cwd" list="paths" placeholder="工作目录（可选）"><datalist id="paths">${cwdOptions()}</datalist>
<div class="row"><input required name="command" placeholder="输入命令" autocomplete="off"><button class="primary">执行</button></div><pre class="console" id="output">等待命令</pre></form>
<section class="bento stack"><div class="row"><h2>远控服务</h2>${go('settings', '配置地址')}</div><div id="services"></div><div id="embedded"></div></section>`;
  paintLive();
  const input = screenControls(),
    servicesEl = $('#services'),
    output = $('#output');
  $('#exec').onsubmit = async (e) => {
    e.preventDefault();
    const fields = Object.fromEntries(new FormData(e.target));
    if (!fields.cwd) delete fields.cwd;
    const run = $('button', e.target);
    run.disabled = true;
    try {
      await remoteCommand(
        'exec',
        fields,
        (r) =>
          (output.textContent = `stdout\n${r.stdout || ''}\nstderr\n${r.stderr || ''}\nexitCode ${r.exitCode ?? '—'}`),
      );
    } catch (err) {
      output.textContent = err.message;
    } finally {
      run.disabled = false;
    }
  };
  api('remote/sidecars')
    .then(({ sidecars }) => {
      servicesEl.innerHTML = Object.entries(services)
        .map(([id, name]) => {
          const item = sidecars.find((c) => serviceId(c) === id) || {};
          const online = Boolean(item.reachable ?? item.online);
          const configured =
            item.configured ?? !!(item.url || online || s.config.sidecars?.[sidecarKeys[id] || id]);
          return `<div class="row item wrap"><b class="grow">${name}</b>${status(online ? '在线' : configured ? '离线' : '未配置', online ? 'good' : 'sub')}${configured ? `<button class="action" data-act="embed" data-id="${id}">嵌入</button><a target="_blank" rel="noopener noreferrer" href="/proxy/${id}/">${icon('open')} 新标签</a>` : ''}</div>`;
        })
        .join('');
    })
    .catch((err) => (servicesEl.textContent = err.message));
  main.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const { act, id, command, key, delta, type } = b.dataset;
    try {
      if (act === 'key' && (await input({ type: 'key', key }))) toast('已发送按键 ' + key);
      if (act === 'scroll') await input({ type: 'scroll', delta: Number(delta) });
      if (act === 'mouse') await input({ type });
      if (act === 'embed' && Object.hasOwn(services, id))
        $('#embedded').innerHTML =
          `<div class="row"><b>${services[id]}</b>${btn('clear', 'x', '关闭')}</div><iframe title="${services[id]}" src="/proxy/${id}/" sandbox="allow-scripts allow-forms allow-same-origin allow-pointer-lock allow-downloads" allowfullscreen></iframe>`;
      if (act === 'clear') $('#embedded').replaceChildren();
      if (act === 'control') {
        if (command === 'lock')
          remoteCommand('action', { action: command }, () => toast('锁屏请求已发送'));
        else {
          await post('remote/action', { action: command });
          toast('已发送控制请求');
        }
      }
    } catch (err) {
      report(err);
    }
  };
}

function radar(el, refresh = false) {
  el.textContent = refresh ? '正在检查 GitHub…' : '读取上游项目…';
  api('upstream/status' + (refresh ? '?refresh=1' : ''))
    .then(({ projects }) => {
      el.innerHTML =
        projects
          .map((p) => {
            const command =
              p.updateCmd ||
              p.installCmd ||
              p.upgradeCommand ||
              p.updateCommand ||
              p.installCommand ||
              p.upgrade;
            const link = safeURL(
              p.releaseUrl ||
                p.latestRelease?.html_url ||
                p.latestRelease?.url ||
                p.latest?.url ||
                p.url ||
                (p.repo ? 'https://github.com/' + p.repo + '/releases' : ''),
            );
            const pill = p.updateAvailable
              ? status('有更新', 'warn')
              : status(
                  p.installed ? '已安装' : p.installStatus || '未安装',
                  p.installed ? 'good' : 'sub',
                );
            return `<article class="bento stack"><div class="row"><h3 class="break">${esc(p.name || p.id)}</h3>${pill}</div>
${rows([
  ['当前版本', p.installedVersion || p.currentVersion || p.current || p.version || p.pinnedVersion],
  [
    '最新 Release',
    p.latestVersion ||
      p.latestRelease?.tag_name ||
      p.latestRelease?.tag ||
      p.latest?.tag ||
      p.latest?.tag_name ||
      p.latestRelease ||
      p.latest,
  ],
])}
<div class="tools wrap">${command ? btn('upgrade', 'copy', '复制升级命令', `data-value="${esc(command)}"`, '升级命令') : ''}${link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">Release ${icon('open', 14)}</a>` : ''}</div></article>`;
          })
          .join('') || empty('清单为空');
    })
    .catch((err) => (el.textContent = err.message));
}
let checkingUpdate = false, installingUpdate = false, updateError = '';
function paintUpdate() {
  const card = $('#app-update');
  if (!card) return;
  const info = s.appUpdate, download = s.updateDownload;
  const desktop = Boolean(window.__TAURI_INTERNALS__ && s.health.auth?.local);
  const busy = ['downloading', 'verifying'].includes(download?.status);
  const check = $('#btn-check-update', card), install = $('#install-update', card);
  check.disabled = checkingUpdate || installingUpdate;
  check.textContent = checkingUpdate ? '检查中…' : '检查更新';
  $('#latest-version', card).textContent = info
    ? '最新版本 v' + info.latestVersion + (info.hasUpdate ? ' · 可更新' : '')
    : '最新版本待检查';
  $('#release-notes', card).textContent = info?.notes?.trim().slice(0, 420) ||
    (info ? '此版本暂无发布说明。' : '检查更新后可查看发布说明。');
  install.hidden = !desktop || !info?.hasUpdate || !info.assets.windowsSetup;
  install.disabled = checkingUpdate || installingUpdate || busy || !info?.assets.windowsSetup?.sha256;
  $('#download-apk', card).hidden = Boolean(info && !info.assets.androidRelease);
  const meter = $('#update-progress', card);
  meter.hidden = !desktop || !busy;
  const percent = download?.percent || 0;
  meter.setAttribute('aria-valuenow', percent);
  $('i', meter).style.width = percent + '%';
  const message = $('#update-message', card);
  const failure = updateError || (desktop && download?.status === 'error' && download.error);
  message.classList.toggle('bad', Boolean(failure));
  message.textContent = failure || (desktop && busy
    ? download.status === 'verifying' ? '下载完成 · 正在校验 SHA-256' : '下载中 ' + percent + '% · 下载后校验 SHA-256'
    : installingUpdate ? '正在准备更新…'
    : !install.hidden && !info.assets.windowsSetup.sha256 ? '缺少 SHA-256 摘要，无法自动安装。'
    : info && !info.hasUpdate ? '当前版本无需更新' : '');
  message.hidden = !message.textContent;
}
on('updater_checked', paintUpdate);
on('updater_progress', (data) => {
  s.updateDownload = data;
  paintUpdate();
});

async function runUpdate(install) {
  if (checkingUpdate || installingUpdate) return;
  checkingUpdate = !install;
  installingUpdate = install;
  updateError = '';
  paintUpdate();
  try {
    if (!install) {
      await checkAppUpdate(true);
      return;
    }
    const state = await downloadWindowsUpdate();
    s.updateDownload = state;
    if (state.status !== 'ready' || !state.sha256Verified || !state.filePath)
      throw new Error(state.error || '安装包尚未通过 SHA-256 校验');
    if (state.version !== s.appUpdate.latestVersion || state.sha256 !== s.appUpdate.assets.windowsSetup.sha256)
      throw new Error('发布文件已变化，请重新检查更新。');
    toast('SHA-256 校验通过，正在安装并重启…');
    await (await import('./native-bridge.js')).installWindowsUpdate(state.filePath);
  } catch (err) {
    updateError = err.message || String(err);
  } finally {
    checkingUpdate = installingUpdate = false;
    paintUpdate();
  }
}

function settings(main) {
  const isDesktopApp = Boolean(window.__TAURI_INTERNALS__);
  if (isDesktopApp) import('./native-bridge.js').then(m => m.controls(main));
  const local = s.health.auth?.local,
    config = s.config,
    ag = config.antigravity || {};
  main.innerHTML = `<section class="bento stack" id="app-update" aria-labelledby="update-title">
<div class="row wrap"><h2 id="update-title">应用更新与版本管理</h2>
<button type="button" class="action" id="btn-check-update">检查更新</button></div>
<div class="tools wrap update-versions"><strong>当前版本 v${esc(s.health.version)}</strong><span id="latest-version"></span></div>
<p id="release-notes"></p>
<div class="tools wrap">
<button type="button" class="primary" id="install-update" hidden>${icon('refresh', 16)}下载并自动更新重启</button>
<a class="action" id="download-apk" href="/api/updater/download?asset=android-release" download>${icon('phone', 16)}下载最新 Android APK</a>
</div>
<div id="update-progress" class="bar" role="progressbar" aria-label="更新下载进度" hidden><i></i></div>
<small id="update-message" role="status" hidden></small></section>
<section class="bento stack"><h2>界面外观</h2><div class="appearances">${Object.entries(
    themes,
  )
    .map(
      ([key, label]) =>
        `<button data-act="theme" data-theme="${key}" aria-pressed="${key === s.desktop.theme}"><span class="mini"><i></i><i></i><i></i></span>${label}</button>`,
    )
    .join('')}</div></section>
<section class="bento stack"><div class="row wrap"><h2>外网直连与原生远控服务</h2>${local ? `<div class="tools wrap">${btn('tunnel-toggle', 'pulse', s.health.tunnel?.running ? '停止外网隧道' : '启动外网隧道', '', s.health.tunnel?.running ? '停止外网隧道' : '开启外网 HTTPS 隧道')}${btn('mc-toggle', 'screen', s.health.meshcentral?.running ? '停止 MeshCentral' : '启动 MeshCentral', '', s.health.meshcentral?.running ? '停止 MeshCentral' : '启动 MeshCentral')}</div>` : ''}</div>
<div class="row wrap"><span>Cloudflare HTTPS 外网隧道</span>${serviceStatus(s.health.tunnel, '未开启')}</div>
${s.health.tunnel?.publicUrl ? `<code class="break">${esc(s.health.tunnel.publicUrl)}</code>` : ''}
<div class="row wrap"><span>MeshCentral 远程桌面服务</span>${serviceStatus(s.health.meshcentral, s.health.meshcentral?.installed ? '初始化中…' : '未安装')}</div>
<small>开启外网隧道后，手机扫码配对可同时记住外网 HTTPS 地址与局域网直连地址。</small></section>
<div class="row wrap"><h2>上游更新雷达</h2>${btn('radar', 'refresh', '检查 GitHub 最新版本', '', '检查 GitHub 最新版本')}</div><div class="grid" id="radar"></div>
<section class="bento stack"><div class="row wrap"><h2>契约冒烟自检</h2>${btn('smoke', 'play', '运行全链路自检', '', '运行全链路自检')}</div><div id="tests"></div></section>
<form class="bento stack" id="config"><h2>连接与集成</h2>${local ? '' : '<p>请在本机编辑连接地址和凭据。</p>'}
<fieldset class="grid" ${local ? '' : 'disabled'}>${Object.entries(services)
    .map(([key, label]) => {
      const side = config.sidecars?.[sidecarKeys[key]] ?? config.sidecars?.[key];
      return `<label>${label}<input type="url" name="${key}" placeholder="http://127.0.0.1:端口" value="${esc(typeof side === 'string' ? side : side?.url)}"></label>`;
    })
    .join('')}
<label>Antigravity · lsAddress<input name="lsAddress" value="${esc(ag.lsAddress)}" placeholder="127.0.0.1:端口"></label>
<label>CSRF Token<input autocomplete="new-password" name="csrfToken" type="password" placeholder="留空保留已有凭据"></label></fieldset>
${local ? '<button class="primary">保存本机配置</button>' : ''}</form>
<section class="bento stack"><div class="row"><h2>手机配对</h2>${local ? btn('regenerate', 'refresh', '重新生成 Token', '', '重新生成 Token') : ''}</div>
${pairing()}${local ? `<div class="tools wrap">${s.pairing?.token ? btn('token', 'copy', '复制配对码', '', '复制配对码') : ''}${(s.health.urls || []).map((url) => btn('address', 'copy', '复制此地址的配对链接', `data-url="${esc(url)}"`, url)).join('')}</div>` : ''}</section>
<section class="bento stack"><h2>原生组件安装位置</h2><p>NodeLane Island Lua 插件</p><code>integrations/nodelane-island/</code><p>DeskBox 自定义小组件</p><code>integrations/deskbox/</code><small>打包说明见对应目录 README.md，无需修改上游源码。</small></section>`;
  $('#btn-check-update').onclick = () => runUpdate(false);
  $('#install-update').onclick = () => runUpdate(true);
  paintUpdate();
  radar($('#radar'));
  $('#config').onsubmit = async (e) => {
    e.preventDefault();
    if (!local) return;
    const fields = Object.fromEntries(new FormData(e.target)),
      sidecars = {};
    for (const key of Object.keys(services)) {
      const value = fields[key].trim();
      if (value && !safeURL(value)) return toast('请输入不含凭据的 HTTP 或 HTTPS 地址');
      sidecars[sidecarKeys[key]] = value;
    }
    const antigravity = { lsAddress: fields.lsAddress.trim() };
    if (fields.csrfToken) antigravity.csrfToken = fields.csrfToken;
    try {
      s.config = await api('config', 'PUT', { sidecars, antigravity });
      e.target.elements.csrfToken.value = '';
      toast('本机配置已保存');
      emit('sessions');
    } catch (err) {
      report(err);
    }
  };
  main.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const { act, theme, value, url } = b.dataset;
    b.disabled = true;
    try {
      if (act === 'theme') emit('save', { theme });
      if (act === 'tunnel-toggle') {
        const stop = Boolean(s.health.tunnel?.running);
        s.health.tunnel = await post(stop ? 'tunnel/stop' : 'tunnel/start');
        if (local) s.pairing = await api('auth/pairing');
        toast(stop ? '外网隧道已关闭' : '已请求开启外网 HTTPS 隧道');
        settings(main);
        inspector();
      }
      if (act === 'mc-toggle') {
        const stop = Boolean(s.health.meshcentral?.running);
        s.health.meshcentral = await post(
          stop ? 'sidecars/meshcentral/stop' : 'sidecars/meshcentral/start',
        );
        settings(main);
        inspector();
      }
      if (act === 'radar') radar($('#radar'), true);
      if (act === 'upgrade') await copy(value);
      if (act === 'smoke') {
        const tests = $('#tests');
        tests.textContent = '正在检查适配器…';
        try {
          const { results, ranAt } = await post('upstream/smoke-test');
          tests.innerHTML =
            `<small>${esc(ranAt)}</small>` +
            results
              .map(
                (r) =>
                  `<div class="item"><div class="row"><b class="grow">${esc(r.name)}</b>${status(r.status || (r.passed ? '通过' : '失败'), /warn|skip|degrad|offline/i.test(r.status) ? 'warn' : r.passed ? 'good' : 'bad')}<small>${number(r.durationMs)} ms</small></div><p>${esc(r.detail)}</p></div>`,
              )
              .join('');
        } catch (err) {
          tests.textContent = err.message;
        }
      }
      if (act === 'token') await copy(s.pairing.token);
      if (act === 'address') {
        const link = new URL(url);
        if (!s.pairing?.token) return toast('请使用二维码或复制主配对链接');
        link.searchParams.set('token', s.pairing.token);
        await copy(link.href);
      }
      if (act === 'regenerate')
        confirmAction('重新生成配对码', '所有已配对设备需要重新登录。', async () => {
          s.pairing = await post('auth/regenerate');
          inspector();
          if (s.view === 'settings') settings(main);
        });
    } catch (err) {
      report(err);
    } finally {
      b.disabled = false;
    }
  };
}
export function render(main, options = {}) {
  cleanup();
  cleanup = () => {};
  main.onclick = main.oninput = main.onsubmit = null;
  const dispose = ({ overview, ai, desktop: deskbox, island: islandHub, remote, settings })[s.view](main, options);
  if (typeof dispose === 'function') cleanup = dispose;
  inspector();
}
