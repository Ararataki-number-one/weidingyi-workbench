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
} from './api.js';
import { deskbox } from './deskbox.js';
export const views = {
  overview: '总览',
  ai: 'AI 会话',
  desktop: '桌面盒子',
  remote: '电脑与远控',
  settings: '设置',
};
const navigate = (detail) => emit('navigate', detail);
const go = (view, label) => `<button class="link" data-view="${view}">${label} ${icon('next', 14)}</button>`;
const empty = (msg) => `<div class="empty">${esc(msg)}</div>`;
const rows = (items) =>
  items
    .map(
      ([label, value]) => `<div class="row meta"><span>${esc(label)}</span><b>${esc(value ?? '—')}</b></div>`,
    )
    .join('');
const tokenCount = (t) =>
  t == null ? '—' : number(typeof t === 'object' ? (t.total ?? (t.input || 0) + (t.output || 0)) : t);
const sessionState = (item) =>
  status(
    {
      running: '运行中',
      idle: '空闲',
      completed: '已完成',
      error: '异常',
      failed: '失败',
      queued: '排队中',
      stopped: '已停止',
    }[item.status] ||
      item.status ||
      '空闲',
    item.status === 'running' ? 'good' : ['failed', 'error'].includes(item.status) ? 'bad' : 'sub',
  );
export function sessions(list, compact = false, full = false) {
  return (
    list
      .map(
        (
          item,
        ) => `<button class="session ${compact ? 'compact' : ''}" data-session="${esc(item.id)}" data-provider="${esc(item.provider)}" aria-current="${s.selected?.id === item.id && s.selected.provider === item.provider}">
    ${badge(item.provider)}<span class="grow"><b class="ellipsis">${item.pinned ? '置顶 · ' : ''}${esc(item.title || item.preview || '未命名会话')}</b>
    ${compact ? '' : `<small class="ellipsis">${provider(item.provider)}　${esc(item.model || '—')} · ${number(item.messageCount)} 条消息${full ? ' · ' + tokenCount(item.tokens) + ' Tokens' : ''}</small>`}</span>
    ${compact ? (item.status === 'running' ? '<i class="beacon live"></i>' : '') : `${sessionState(item)}<small class="time">${ago(item.updatedAt)}</small>`}</button>`,
      )
      .join('') || empty('暂无会话')
  );
}
function machineArt() {
  return `<svg class="laptop" viewBox="0 0 220 124" aria-hidden="true">
   <defs><linearGradient id="blueSky" x1="0" y1="0" x2=".85" y2="1"><stop stop-color="#071f71"/><stop offset=".45" stop-color="#128afa"/><stop offset=".72" stop-color="#7dd8ff"/><stop offset="1" stop-color="#4372fc"/></linearGradient>
   <linearGradient id="wave" x2=".35" y2="1"><stop stop-color="#dbfeff"/><stop offset=".3" stop-color="#59cdff"/><stop offset=".65" stop-color="#1262ed"/><stop offset="1" stop-color="#15147f"/></linearGradient>
   <linearGradient id="case"><stop stop-color="#858b99"/><stop offset=".12" stop-color="#dadee8"/><stop offset=".52" stop-color="#acb1be"/><stop offset=".9" stop-color="#e3e7ef"/><stop offset="1" stop-color="#797f8d"/></linearGradient>
   <clipPath id="display"><rect x="34" y="9" width="152" height="95" rx="4"/></clipPath></defs>
   <rect x="29" y="4" width="162" height="106" rx="8" fill="#1d1f27" stroke="#9297a3" stroke-width="1.5"/>
   <g clip-path="url(#display)"><path d="M30 8H190V108H30z" fill="url(#blueSky)"/>
   <path d="M0 80Q68 88 100 35T200 -25V120H0" fill="url(#wave)"/>
   <path d="M10 26C78 43 92 118 200 17V110H10" fill="url(#wave)"/>
   <path d="M6 38C80 32 94 129 210 50V140H20" fill="url(#wave)"/>
   <path d="M35 110Q89 56 190 100V120H35" fill="url(#blueSky)"/></g>
   <path d="M12 108H208Q208 115 192 115H28Q12 115 12 108" fill="url(#case)"/><path d="M92 108h36q0 3-6 3H98q-6 0-6-3" fill="#878d9c"/></svg>`;
}
function pairingURL(p) {
  const first = (p.urls || p.pairingUrls || p.links || [])[0];
  const raw = p.pairingUrl || p.pairUrl || p.url || first?.url || first?.pairingUrl || first;
  if (typeof raw !== 'string' || !safeURL(raw)) return '';
  const url = new URL(raw);
  if (p.token && !url.searchParams.has('token')) url.searchParams.set('token', p.token);
  return url.href;
}
function pairing() {
  if (!s.health.auth?.local) return '<p class="sub">在电脑本机打开设置，获取配对二维码。</p>';
  const p = s.pairing;
  if (!p) return '<small>等待本机配对信息…</small>';
  const first = (p.urls || p.pairingUrls || [])[0];
  const url = pairingURL(p);
  const svg = p.qrSvg || p.svg || p.qr || first?.qrSvg || p.links?.[0]?.qrSvg;
  const qr = svg?.startsWith?.('data:image/svg+xml')
    ? svg
    : typeof svg === 'string'
      ? 'data:image/svg+xml;charset=utf-8,' + enc(svg)
      : '';
  return `<div class="pairing">${qr ? `<img alt="手机配对二维码" src="${esc(qr)}">` : ''}
    <div class="stack"><b>扫码连接手机</b><small>使用同一局域网或 Tailscale 网络</small>
    ${url ? btn('copy-pair', 'copy', '复制配对链接', '', '复制链接') : ''}</div></div>`;
}
export function inspector() {
  const el = $('#inspection');
  if (!el) return;
  const a = s.selected;
  el.innerHTML = `${
    a
      ? `<section class="stack"><h3>当前会话</h3><strong class="break">${esc(a.title)}</strong>
   ${rows([
     ['提供方', provider(a.provider)],
     ['模型', a.model],
     ['Tokens', tokenCount(a.tokens)],
     ['输入 / 输出', number(a.tokens?.input) + ' / ' + number(a.tokens?.output)],
     ['缓存读取', number(a.tokens?.cacheRead)],
     ['CWD', a.cwd],
   ])}</section>`
      : ''
  }
    <section class="stack computer"><h3>${icon('screen', 17)} 当前电脑</h3>${machineArt()}
    <div class="center"><b data-host></b><small data-platform></small></div><div id="hardware"></div>
    ${go('remote', '查看电脑详情')}</section>
    <section class="stack"><h3>${icon('phone', 17)} 手机配对</h3>${pairing()}</section>
    <section class="stack"><h3>${icon('pulse', 17)} 服务连接</h3>
      <div class="row">未定义 Hub ${status(s.connected ? '在线' : '连接中', s.connected ? 'good' : 'sub')}</div>
      <div class="row">外网 HTTPS 隧道 ${status(s.health.tunnel?.ready ? '已贯通' : s.health.tunnel?.running ? '启动中' : '未开启', s.health.tunnel?.ready ? 'good' : s.health.tunnel?.running ? 'warn' : 'sub')}</div>
      <div class="row">MeshCentral ${status(s.health.meshcentral?.ready ? '在线' : s.health.meshcentral?.running ? '启动中' : '未运行', s.health.meshcentral?.ready ? 'good' : 'sub')}</div>
      <div class="row">Antigravity ${status(s.ag.connected ? '已连接' : s.ag.configured ? '离线' : '未配置', s.ag.connected ? 'good' : 'sub')}</div></section>`;
  paintHardware();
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
function tile(glyph, label, value, caption, progress, color) {
  return `<section class="bento metric-tile ${color}"><div class="tools"><span class="tile-icon">${icon(glyph, 17)}</span>${label}</div>
   <strong>${value}</strong>${bar(progress)}<small class="ellipsis" title="${esc(caption)}">${esc(caption)}</small></section>`;
}
function networkCard() {
  return `<section class="bento stack network"><div class="row"><h2>${icon('pulse')} 实时网络</h2><small>最近 30 次采样</small></div>
   <div class="rates"></div><div class="network-chart"></div><div class="row"><small>较早</small><small>现在</small></div></section>`;
}
function overview(main) {
  main.innerHTML = `<div class="metrics"></div>
    <section class="bento recent"><div class="row"><h2>${icon('ai')} 近期 AI 会话</h2>${go('ai', '查看全部')}</div>
    <div id="recent"></div></section>
    <div class="grid bottom">${networkCard()}
    <section class="bento stack"><div class="row"><h2>${icon('screen')} 电脑状态</h2>${go('remote', '详情')}</div><div id="overview-host"></div></section></div>
    <section class="bento stack pair-card"><div class="row"><h2>${icon('phone')} 手机配对</h2>${go('settings', '管理')}</div>${pairing()}</section>`;
  refreshSessionsUI();
  paintLive();
}
export function paintLive() {
  paintHardware();
  const m = s.metrics,
    { ai = {}, cpu = {}, memory = {}, network = {}, todos, deskboxCount } = s.summary;
  const count = typeof todos === 'object' ? (todos?.pending ?? todos?.total) : todos;
  if ($('.metrics')) {
    $('.metrics').innerHTML =
      tile(
        'spark',
        '活跃 AI 会话',
        number(ai.active),
        'Codex ' + number(ai.codex) + ' · Antigravity ' + number(ai.antigravity),
        (100 * ai.active) / Math.max(1, s.sessions.length),
        'blue',
      ) +
      tile('cpu', 'CPU 负载', pct(cpu.percent), m.cpu?.model || '等待硬件信息', cpu.percent, 'purple') +
      tile('ram', '内存占用', pct(memory.percent), memCaption(m.memory || {}), memory.percent, 'teal') +
      tile(
        'desktop',
        '桌面盒子',
        number(deskboxCount),
        number(count) + ' 项待办 · ' + number(s.summary.notes) + ' 条便签',
        (100 * s.productivity.todos.filter((t) => t.done || t.completed).length) /
          Math.max(1, s.productivity.todos.length),
        'orange',
      );
    $('#overview-host').innerHTML =
      `<strong>${esc(host())}</strong>` +
      rows([
        ['运行时间', elapsed()],
        ['数据源', m.source],
        ['运行任务', ai.runningJobs],
      ]) +
      diskList(m.disks?.slice(0, 1));
  }
  if ($('.rates')) {
    $('.rates').innerHTML =
      `<span>下载 <b>${speed(network.rxBps)}</b></span><span>上传 <b>${speed(network.txBps)}</b></span>`;
    $('.network-chart').innerHTML = chart(true);
  }
  if ($('#telemetry')) telemetry(m);
}
function filtered() {
  const q = $('#filter-ai')?.value.toLowerCase() || '';
  return s.sessions.filter((a) =>
    [a.title, a.provider, a.model, a.preview].join(' ').toLowerCase().includes(q),
  );
}
export function refreshSessionsUI() {
  if ($('#recent')) $('#recent').innerHTML = sessions(s.sessions.slice(0, 5));
  if ($('#all-sessions')) $('#all-sessions').innerHTML = sessions(filtered(), false, true);
  if ($('#connection'))
    $('#connection').innerHTML =
      status(s.ag.connected ? '已连接' : '未连接', s.ag.connected ? 'good' : 'warn') +
      ' ConversationService · ' +
      esc(s.ag.message || 'Antigravity');
}
function markdown(text) {
  return String(text ?? '')
    .split(/\x60{3}/)
    .map((block, i) => {
      if (i % 2) return '<pre><code>' + esc(block.replace(/^[\w.+#-]*\r?\n/, '')) + '</code></pre>';
      const codes = [];
      const withTokens = block.replace(/\x60([^\x60\n]+)\x60/g, (_, code) => {
        codes.push('<code>' + esc(code) + '</code>');
        return '\u0000CODE' + (codes.length - 1) + '\u0000';
      });
      return esc(withTokens)
        .replace(/\*\*([^\n*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codes[Number(idx)] || '');
    })
    .join('');
}
const fold = (name, data) =>
  data
    ? `<details><summary>${esc(name)}</summary><pre>${esc(typeof data === 'string' ? data : JSON.stringify(data, null, 2))}</pre></details>`
    : '';
export async function refreshConversation() {
  const a = s.selected;
  if (!a || !$('#conversation')) return;
  const detail = await api('ai/sessions/' + enc(a.provider) + '/' + enc(a.id));
  if (s.selected !== a || !$('#conversation')) return;
  const old = $('.timeline');
  const bottom = old.scrollHeight - old.scrollTop - old.clientHeight < 30;
  const scroll = old.scrollTop;
  const expanded = $$('details', old).map((d) => d.open);
  s.selected = detail;
  $('#conversation').innerHTML = conversation(detail);
  $$('.timeline details').forEach((d, i) => (d.open = !!expanded[i]));
  const timeline = $('.timeline');
  timeline.scrollTop = bottom ? timeline.scrollHeight : scroll;
  inspector();
}
function conversation(a) {
  return `<div class="row wrap"><h2 class="break">${esc(a.title)}</h2>
  <div class="tools">${sessionState(a)}${
    a.provider === 'antigravity'
      ? ['pin', 'star']
          .map((key, i) => {
            const prop = i ? 'starred' : 'pinned';
            return btn(
              'annotate',
              key,
              (a[prop] ? '取消' : '') + (i ? '星标' : '置顶'),
              `data-prop="${prop}" aria-pressed="${!!a[prop]}"`,
            );
          })
          .join('')
      : ''
  }</div></div>
  <small>${provider(a.provider)} · ${esc(a.model)} · ${number(a.messageCount)} 条消息 · ${tokenCount(a.tokens)} Tokens · ${ago(a.updatedAt)}</small>
  <div class="timeline">${
    (a.messages || [])
      .map((m) => {
        const role = m.role === 'user' ? 'user' : m.role === 'error' ? 'bad' : 'assistant';
        if (['event', 'tool'].includes(m.role))
          return fold(m.name || m.toolName || (m.role === 'tool' ? '工具调用' : '会话事件'), m.content || m);
        return `<article class="${role}"><small>${role === 'user' ? '你' : provider(a.provider)} · ${ago(m.timestamp || m.createdAt)}</small>
    ${fold('思考过程', m.thinking)}${m.toolCalls?.length ? fold('工具调用 · ' + m.toolCalls.map((t) => t.name).join('、'), m.toolCalls) : ''}<div class="message">${markdown(m.content)}</div></article>`;
      })
      .join('') || empty('暂无消息')
  }</div>`;
}
export function jobsUI() {
  const el = $('#jobs');
  if (!el) return;
  const job = s.jobs.find((j) => j.id === s.focusJob) || s.jobs[0];
  if (!job) {
    el.innerHTML = '';
    return;
  }
  el.innerHTML = `<div class="row"><h3>${icon('terminal')} 任务输出</h3>${sessionState(job)}</div>
    <select aria-label="任务记录">${s.jobs.map((j) => `<option value="${esc(j.id)}" ${j.id === job.id ? 'selected' : ''}>${provider(j.provider)} · ${esc(j.prompt || j.id)}</option>`).join('')}</select>
    <pre class="console">${esc(job.output)}<span>${esc(job.error)}</span>${job.exitCode != null ? '\nexitCode ' + number(job.exitCode) : ''}</pre>`;
  $('select', el).onchange = (e) => {
    s.focusJob = e.target.value;
    jobsUI();
  };
  const log = $('pre', el);
  log.scrollTop = log.scrollHeight;
}
function ai(main, { cwd }) {
  const a = s.selected;
  main.innerHTML = `<div id="connection" class="sub"></div>
    ${a ? `<div class="bento stack" id="conversation">${conversation(a)}</div>` : ''}
    <form class="bento stack" id="composer">
    <div class="tools wrap"><select aria-label="发送方式" name="mode">
    ${a?.provider === 'codex' ? '<option value="queue">继续 Codex · queue</option><option value="exec">继续 Codex · exec</option>' : ''}
    <option value="new">新建 Codex 任务</option><option value="ag" ${a?.provider === 'antigravity' ? 'selected' : ''}>新建 Antigravity 对话</option></select>
    <input name="cwd" placeholder="工作目录（可选）" list="paths" value="${esc(cwd || a?.cwd)}"><datalist id="paths">${cwdOptions()}</datalist></div>
    <textarea name="prompt" required rows="3" placeholder="输入消息或分派任务…"></textarea>
    <div class="row"><small>⌘ / Ctrl + Enter 发送</small><button class="primary">${icon('send')} 发送</button></div></form>
    <section class="bento stack" id="jobs"></section>
    <section class="bento"><div class="row"><h2>全部会话</h2>${btn('new', 'plus', '新建会话', '', '新建会话')}</div>
    <input type="search" id="filter-ai" placeholder="搜索标题、模型或提供方…"><div id="all-sessions"></div></section>`;
  refreshSessionsUI();
  jobsUI();
  $('#filter-ai').oninput = refreshSessionsUI;
  if ($('.timeline')) $('.timeline').scrollTop = $('.timeline').scrollHeight;
  const form = $('#composer'),
    { mode, cwd: field, prompt } = form.elements;
  mode.onchange = () => (field.hidden = mode.value === 'ag');
  mode.onchange();
  if (cwd) prompt.focus();
  prompt.onkeydown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.isComposing) form.requestSubmit();
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!prompt.value.trim() || $('button', form).disabled) return;
    const body = { provider: mode.value === 'ag' ? 'antigravity' : 'codex', prompt: prompt.value };
    if (body.provider === 'codex' && field.value) body.cwd = field.value;
    if (body.provider === 'antigravity' && a?.provider === 'antigravity') body.conversationId = a.id;
    if (['queue', 'exec'].includes(mode.value)) Object.assign(body, { sessionId: a.id, mode: mode.value });
    $('button', form).disabled = true;
    try {
      await send(body);
      if (prompt.value === body.prompt) prompt.value = '';
    } catch (err) {
      report(err);
    } finally {
      $('button', form).disabled = false;
    }
  };
  main.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    if (b.dataset.act === 'new') navigate({ view: 'ai' });
    if (b.dataset.act === 'annotate') {
      const prop = b.dataset.prop;
      const current = s.selected;
      b.disabled = true;
      try {
        await api('ai/sessions/antigravity/' + enc(a.id), 'PATCH', {
          annotations: { [prop]: !current[prop] },
        });
        current[prop] = !current[prop];
        a[prop] = current[prop];
        b.setAttribute('aria-pressed', String(a[prop]));
        b.title = b.ariaLabel = (a[prop] ? '取消' : '') + (prop === 'pinned' ? '置顶' : '星标');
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
const serviceId = (item) => String(item.id || item.key || item.service || item.name).toLowerCase();
const actionNames = { mute: 'volume_mute', play: 'media_play_pause', skip: 'media_next', lock: 'lock' };
function telemetry(m) {
  const cpu = m.cpu || {},
    memory = m.memory || {},
    gpu = [m.gpu || m.gpus].flat().filter(Boolean);
  $('#telemetry').innerHTML =
    `<section class="bento stack"><div class="row"><h2>${icon('cpu')} CPU · ${pct(cpu.percent)}</h2>${status(m.source || '等待数据', 'blue')}</div>
    <small>${esc(cpu.model)} · ${number(cpu.cores ?? cpu.logicalCores ?? cpu.count)} 核</small>
    <div class="rates"><span>CPU ${pct(cpu.percent)}</span><span>内存 ${pct(memory.percent)}</span></div>${chart()}</section>
    <section class="bento stack"><h2>${icon('disk')} 内存与磁盘</h2><div class="row">内存<small>${memCaption(memory)}</small></div>
    ${bar(memory.percent)}${diskList(m.disks)}
    ${gpu.map((g) => `<small>GPU · ${esc(g.name || g.model || g)} ${pct(g.percent ?? g.utilization)}</small>`).join('')}</section>`;
  $('#processes').innerHTML =
    `<table><thead><tr><th>进程</th><th>PID</th><th>CPU</th><th>内存</th></tr></thead><tbody>
   ${(m.topProcesses || []).map((p) => `<tr><td>${esc(p.name || p.command)}</td><td>${number(p.pid)}</td><td>${pct(p.cpuPercent ?? p.cpu)}</td><td>${bytes(p.memoryBytes ?? p.rssBytes ?? p.memory ?? p.rss)}</td></tr>`).join('')}</tbody></table>`;
}
let cleanup = () => {};
function remote(main) {
  main.innerHTML = `<div class="grid" id="telemetry"></div><div class="grid">${networkCard()}
    <section class="bento stack"><h2>高占用进程</h2><div id="processes"></div></section></div>
    <section class="bento stack"><div class="row wrap"><h2>${icon('screen')} 实时交互控屏</h2><div class="tools"><label><input type="checkbox" id="poll"> 每 1.5 秒实时流</label>
    ${btn('capture', 'refresh', '刷新画面', '', '刷新画面')}</div></div>
    <small>点击画面即可左键操控，双击执行双击，右键点击发送右键；下方支持快捷按键与中文直接输入。</small>
    <div id="shot" style="cursor:crosshair;touch-action:manipulation">${empty('点击「刷新画面」或勾选实时流开始操控桌面')}</div>
    <div class="tools wrap">${['Win', 'Esc', 'Enter', 'Backspace', 'Alt+Tab', 'Win+D'].map((k) => `<button type="button" class="action" data-act="key" data-key="${k}">${k}</button>`).join('')}
    <button type="button" class="action" data-act="scroll" data-delta="360">滚轮 ↑</button>
    <button type="button" class="action" data-act="scroll" data-delta="-360">滚轮 ↓</button></div>
    <form id="type-text" class="row"><input name="text" required placeholder="输入英文或中文直接键入电脑当前焦点窗口…" autocomplete="off"><button class="action">发送输入</button></form>
    <div class="tools wrap">${['静音', '播放 / 暂停', '下一曲', '锁屏'].map((label, i) => btn('control', Object.keys(actionNames)[i], label, `data-command="${Object.values(actionNames)[i]}"`, label)).join('')}</div></section>
    <form id="exec" class="bento stack"><h2>${icon('terminal')} Web 终端</h2>
    <input name="cwd" list="paths" placeholder="工作目录（可选）"><datalist id="paths">${cwdOptions()}</datalist>
    <div class="row"><input required name="command" placeholder="输入命令" autocomplete="off"><button class="primary">执行</button></div>
    <pre class="console" id="output">等待命令</pre></form>
    <section class="bento stack"><div class="row"><h2>远控服务</h2>${go('settings', '配置地址')}</div>
    <div id="services"></div><div id="embedded"></div></section>`;
  paintLive();
  const shot = $('#shot'),
    poll = $('#poll'),
    servicesEl = $('#services'),
    output = $('#output');
  let interval,
    src,
    pending = false;
  const controller = new AbortController();
  cleanup = () => {
    clearInterval(interval);
    controller.abort();
    if (src) URL.revokeObjectURL(src);
  };
  async function capture() {
    if (pending) return;
    pending = true;
    try {
      const blob = await api('remote/screenshot?t=' + Date.now(), 'GET', undefined, {
        image: true,
        signal: controller.signal,
      });
      if (src) URL.revokeObjectURL(src);
      src = URL.createObjectURL(blob);
      const img = new Image();
      img.alt = '电脑屏幕（点击可操控）';
      img.src = src;
      img.draggable = false;
      shot.replaceChildren(img);
    } catch (err) {
      poll.checked = false;
      clearInterval(interval);
      shot.textContent = err.message;
    } finally {
      pending = false;
    }
  }
  function relCoords(ev) {
    const img = $('img', shot);
    if (!img) return null;
    const rect = img.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height)),
    };
  }
  shot.onclick = async (ev) => {
    const pos = relCoords(ev);
    if (!pos) return;
    try {
      await post('remote/input', { type: 'click', ...pos });
      setTimeout(capture, 280);
    } catch (err) { report(err); }
  };
  shot.ondblclick = async (ev) => {
    const pos = relCoords(ev);
    if (!pos) return;
    ev.preventDefault();
    try {
      await post('remote/input', { type: 'double_click', ...pos });
      setTimeout(capture, 280);
    } catch (err) { report(err); }
  };
  shot.oncontextmenu = async (ev) => {
    const pos = relCoords(ev);
    if (!pos) return;
    ev.preventDefault();
    try {
      await post('remote/input', { type: 'right_click', ...pos });
      setTimeout(capture, 280);
    } catch (err) { report(err); }
  };
  $('#type-text').onsubmit = async (e) => {
    e.preventDefault();
    const input = e.target.elements.text;
    const text = input.value;
    if (!text) return;
    try {
      await post('remote/input', { type: 'text', text });
      input.value = '';
      toast('已键入电脑');
      setTimeout(capture, 280);
    } catch (err) { report(err); }
  };
  poll.onchange = () => {
    clearInterval(interval);
    if (poll.checked) {
      capture();
      interval = setInterval(() => {
        if (!document.hidden) capture();
      }, 1500);
    }
  };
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
          const configured = item.configured ?? !!(item.url || online || s.config.sidecars?.[sidecarKeys[id] || id]);
          return `<div class="row item wrap"><b class="grow">${name}</b>${status(online ? '在线' : configured ? '离线' : '未配置', online ? 'good' : 'sub')}
      ${configured ? `<button class="action" data-act="embed" data-id="${id}">嵌入</button><a target="_blank" rel="noopener" href="/proxy/${id}/">${icon('open')} 新标签</a>` : ''}</div>`;
        })
        .join('');
    })
    .catch((err) => (servicesEl.textContent = err.message));
  main.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const { act, id, command, key, delta } = b.dataset;
    try {
      if (act === 'capture') await capture();
      if (act === 'key') {
        await post('remote/input', { type: 'key', key });
        toast('已发送按键 ' + key);
        setTimeout(capture, 280);
      }
      if (act === 'scroll') {
        await post('remote/input', { type: 'scroll', delta: Number(delta) });
        setTimeout(capture, 280);
      }
      if (act === 'embed')
        $('#embedded').innerHTML =
          `<div class="row"><b>${services[id]}</b>${btn('clear', 'x', '关闭')}</div><iframe title="${services[id]}" src="/proxy/${id}/" sandbox="allow-scripts allow-forms allow-same-origin allow-pointer-lock allow-downloads" allowfullscreen></iframe>`;
      if (act === 'clear') $('#embedded').innerHTML = '';
      if (act === 'control') {
        if (command === 'lock') remoteCommand('action', { action: command }, () => toast('锁屏请求已发送'));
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
function safeURL(value) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {}
  return '';
}
function radar(el, refresh = false) {
  el.textContent = refresh ? '正在检查 GitHub…' : '读取上游项目…';
  api('upstream/status' + (refresh ? '?refresh=1' : ''))
    .then(({ projects }) => {
      el.innerHTML =
        projects
          .map((p) => {
            const command = p.updateCmd || p.installCmd || p.upgradeCommand || p.updateCommand || p.installCommand || p.upgrade;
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
              : status(p.installed ? '已安装' : p.installStatus || '未安装', p.installed ? 'good' : 'sub');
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
      <div class="tools wrap">${command ? btn('upgrade', 'copy', '复制升级命令', `data-value="${esc(command)}"`, '升级命令') : ''}
      ${link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">Release ${icon('open', 14)}</a>` : ''}</div></article>`;
          })
          .join('') || empty('清单为空');
    })
    .catch((err) => (el.textContent = err.message));
}
const sidecarKeys = {
  meshcentral: 'meshCentralUrl',
  quickdesk: 'quickDeskUrl',
  glances: 'glancesUrl',
  farfield: 'farfieldUrl',
  porta: 'portaUrl',
  ttyd: 'ttydUrl',
};
function settings(main) {
  const local = s.health.auth?.local,
    config = s.config,
    ag = config.antigravity || {};
  main.innerHTML = `<section class="bento stack"><h2>界面外观</h2><div class="appearances">
    ${Object.entries(themes)
      .map(
        ([
          key,
          label,
        ]) => `<button data-act="theme" data-theme="${key}" aria-pressed="${key === s.desktop.theme}">
    <span class="mini"><i></i><i></i><i></i></span>${label}</button>`,
      )
      .join('')}</div></section>
    <section class="bento stack"><div class="row wrap"><h2>外网直连与原生远控服务</h2>
    ${local ? `<div class="tools wrap">
      ${btn('tunnel-toggle', 'pulse', s.health.tunnel?.running ? '停止外网隧道' : '启动外网隧道', '', s.health.tunnel?.running ? '停止外网隧道' : '开启外网 HTTPS 隧道')}
      ${btn('mc-toggle', 'screen', s.health.meshcentral?.running ? '停止 MeshCentral' : '启动 MeshCentral', '', s.health.meshcentral?.running ? '停止 MeshCentral' : '启动 MeshCentral')}
    </div>` : ''}</div>
    <div class="row"><span>Cloudflare HTTPS 外网隧道</span>${status(s.health.tunnel?.ready ? '已贯通（4G/5G 可直连）' : s.health.tunnel?.running ? '建立中…' : '未开启', s.health.tunnel?.ready ? 'good' : s.health.tunnel?.running ? 'warn' : 'sub')}</div>
    ${s.health.tunnel?.publicUrl ? `<code class="break">${esc(s.health.tunnel.publicUrl)}</code>` : ''}
    <div class="row"><span>MeshCentral 远程桌面服务</span>${status(s.health.meshcentral?.ready ? '运行中 (127.0.0.1:4430)' : s.health.meshcentral?.running ? '初始化中…' : s.health.meshcentral?.installed ? '已安装未运行' : '未安装', s.health.meshcentral?.ready ? 'good' : 'sub')}</div>
    <small>开启外网隧道后，手机扫码一次即同时记住外网 HTTPS 地址与局域网直连地址，在家与出门自动无缝切换，手机无需安装任何 VPN。</small></section>
    <div class="row wrap"><h2>上游更新雷达</h2>${btn('radar', 'refresh', '检查 GitHub 最新版本', '', '检查 GitHub 最新版本')}</div><div class="grid" id="radar"></div>
    <section class="bento stack"><div class="row wrap"><h2>契约冒烟自检</h2>${btn('smoke', 'play', '运行全链路自检', '', '运行全链路自检')}</div><div id="tests"></div></section>
    <form class="bento stack" id="config"><h2>连接与集成</h2>
    ${local ? '' : '<p>请在本机编辑连接地址和凭据。</p>'}
    <fieldset class="grid" ${local ? '' : 'disabled'}>${Object.entries(services)
      .map(([key, label]) => {
        const configKey = sidecarKeys[key] || key;
        const side = config.sidecars?.[configKey] ?? config.sidecars?.[key];
        return `<label>${label}<input type="url" name="${key}" placeholder="http://127.0.0.1:端口" value="${esc(typeof side === 'string' ? side : side?.url)}"></label>`;
      })
      .join('')}
    <label>Antigravity · lsAddress<input name="lsAddress" value="${esc(ag.lsAddress)}" placeholder="127.0.0.1:端口"></label>
    <label>CSRF Token<input autocomplete="new-password" name="csrfToken" type="password" placeholder="留空保留已有凭据"></label></fieldset>
    ${local ? '<button class="primary">保存本机配置</button>' : ''}</form>
    <section class="bento stack"><div class="row"><h2>手机配对</h2>${local ? btn('regenerate', 'refresh', '重新生成 Token', '', '重新生成 Token') : ''}</div>
    ${pairing()}${
      local
        ? `<div class="tools wrap">${s.pairing?.token ? btn('token', 'copy', '复制配对码', '', '复制配对码') : ''}
    ${(s.health.urls || []).map((url) => btn('address', 'copy', '复制此地址的配对链接', `data-url="${esc(url)}"`, url)).join('')}</div>`
        : ''
    }</section>
    <section class="bento stack"><h2>原生组件安装位置（零 Fork 桥接包）</h2>
    <p>NodeLane Island Lua 插件</p><code>integrations/nodelane-island/symhub_island.lua</code>
    <p>DeskBox 自定义小组件</p><code>integrations/deskbox/symhub-widget/</code><small>打包说明见对应目录 README.md；无需修改上游源码。</small></section>`;
  radar($('#radar'));
  $('#config').onsubmit = async (e) => {
    e.preventDefault();
    if (!local) return;
    const fields = Object.fromEntries(new FormData(e.target));
    const sidecars = {};
    for (const key of Object.keys(services)) {
      const value = fields[key].trim();
      if (value && !safeURL(value)) return toast('请输入不含凭据的 HTTP 或 HTTPS 地址');
      const configKey = sidecarKeys[key] || key;
      sidecars[configKey] = value;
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
        toast(stop ? '外网隧道已关闭' : '外网 HTTPS 隧道已贯通');
        settings(main);
        inspector();
      }
      if (act === 'mc-toggle') {
        const stop = Boolean(s.health.meshcentral?.running);
        s.health.meshcentral = await post(stop ? 'sidecars/meshcentral/stop' : 'sidecars/meshcentral/start');
        toast(stop ? 'MeshCentral 已停止' : 'MeshCentral 已启动');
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
                (r) => `<div class="item"><div class="row"><b class="grow">${esc(r.name)}</b>
           ${status(r.status || (r.passed ? '通过' : '失败'), /warn|skip|degrad|offline/i.test(r.status) ? 'warn' : r.passed ? 'good' : 'bad')}<small>${number(r.durationMs)} ms</small></div><p>${esc(r.detail)}</p></div>`,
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
export async function copyPair() {
  const p = s.pairing;
  if (p && pairingURL(p)) await copy(pairingURL(p));
}
export function render(main, options = {}) {
  cleanup();
  cleanup = () => {};
  main.onclick = main.oninput = main.onsubmit = null;
  ({ overview, ai, desktop: deskbox, remote, settings })[s.view](main, options);
  inspector();
}
