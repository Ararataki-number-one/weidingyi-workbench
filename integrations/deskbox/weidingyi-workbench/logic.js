// DeskBox persists state and source responses. Keep titles in computed only,
// returned by an interactive GET that is never part of automatic polling.
function hidePreview(view) {
  view.sessions = [];
  view.previewHint = '';
  view.previewUntil = 0;
  view.previewId = '';
}

function offline(view) {
  hidePreview(view);
  view.activity = 'Undef · 离线';
  view.active = view.activity;
  view.jobs = '任务未知';
  view.jobTone = 'subtle';
  view.network = '检查 Undef 版本及「组件设置 → 权限与安全」';
  view.load = '确认已开启「局域网与本地服务」';
  view.tunnel = '隧道未知';
  view.tone = 'warning';
}

export function onInit(ctx) {
  const view = ctx.computed;
  if (!view.active || ctx.state.sourceStatus === 'error' || ctx.state.sourceStatus === 'auth_required') {
    offline(view);
  }
  if (!view.result) view.result = '选择发送目标后立即提交任务。';
  view.sendId ??= '';
  onTick(ctx);
}

const unconfirmed = '未确认提交结果，请在工作台核实后再重试。';
const unavailable = '无法读取会话，请检查本机服务与权限。';

function nextId(view, kind) {
  view.sequence = (view.sequence || 0) + 1;
  return kind + '-' + view.sequence;
}

export function onTick(ctx) {
  const view = ctx.computed;
  const now = ctx.env.nowMs;
  // The host suspends ticks while hidden. Expire on resume or clock rollback.
  if (view.previewUntil && (now >= view.previewUntil || now < view.previewUntil - 30000)) hidePreview(view);
  // A denied LocalNetwork permission can return without an HTTP callback.
  if (view.previewId && now >= view.previewUntil - 20000) {
    view.previewId = '';
    view.previewHint = unavailable;
  }
  if (view.sendId && (now >= view.sendUntil || now < view.sendUntil - 20000)) {
    view.sendId = '';
    view.result = unconfirmed;
  }
}

export function togglePreview(ctx) {
  const view = ctx.computed;
  if (view.previewUntil) return hidePreview(view);
  view.previewHint = '正在读取最近会话…';
  view.previewUntil = ctx.env.nowMs + 30000;
  view.previewId = nextId(view, 'recent');
  ctx.dispatch({
    type: 'http.request', id: view.previewId, method: 'GET',
    url: 'http://127.0.0.1:4318/api/ai/sessions?limit=3&compact=1',
    timeoutMs: 8000, onComplete: 'onHttpResponse',
  });
}

function showSessions(view, res) {
  view.previewId = '';
  const rows = res.data?.sessions;
  if (!res.ok || !Array.isArray(rows)) {
    view.previewHint = unavailable;
    return;
  }
  const sessions = [];
  for (const row of rows.slice(0, 3)) {
    if (!row || !['codex', 'antigravity'].includes(row.provider) ||
        !['idle', 'running'].includes(row.status)) continue;
    const provider = row.provider === 'codex' ? 'Codex' : 'Antigravity';
    const raw = typeof row.title === 'string' && row.title !== row.id ? row.title : '';
    const title = raw.slice(0, 256).replace(/[\s\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim();
    const running = row.status === 'running';
    sessions.push({
      title: provider + ' · ' + (Array.from(title).slice(0, 42).join('') || '未命名会话'),
      status: running ? '运行中' : '空闲', tone: running ? 'accent' : 'subtle',
    });
  }
  view.sessions = sessions;
  view.previewHint = sessions.length ? '' : rows.length ? '会话数据格式异常。' : '暂无最近会话。';
}

function speed(bytes) {
  return bytes >= 1048576
    ? (bytes / 1048576).toFixed(1) + ' MB/s'
    : (bytes / 1024).toFixed(1) + ' KB/s';
}

export function onSourceData(ctx, sourceId, rawText) {
  if (sourceId !== 'overview') return;
  const view = ctx.computed;
  try {
    const { ai, network, cpu, memory, tunnel } =
      typeof rawText === 'string' ? JSON.parse(rawText) : rawText;
    if (![ai.active, ai.runningJobs].every(n => Number.isSafeInteger(n) && n >= 0) ||
        ![network.rxBps, network.txBps].every(n => Number.isFinite(n) && n >= 0) ||
        ![cpu.percent, memory.percent].every(n => Number.isFinite(n) && n >= 0 && n <= 100) ||
        typeof tunnel.ready !== 'boolean') {
      return offline(view);
    }
    view.active = '活跃 AI ' + ai.active;
    view.jobs = ai.runningJobs ? '运行中 ' + ai.runningJobs + ' 项' : '空闲';
    view.jobTone = ai.runningJobs ? 'accent' : 'subtle';
    view.activity = view.active + '   ·   ' + view.jobs;
    view.network = '↓ ' + speed(network.rxBps) + '    ↑ ' + speed(network.txBps);
    view.load = 'CPU ' + Math.round(cpu.percent) + '%     RAM ' + Math.round(memory.percent) + '%';
    view.tunnel = tunnel.ready ? '隧道在线' : tunnel.running ? '隧道连接中' : '隧道离线';
    view.tone = tunnel.ready ? 'emerald' : 'subtle';
  } catch {
    offline(view);
  }
}

function send(ctx, provider, clipboard = false) {
  if (ctx.computed.sendId) return;
  const prompt = clipboard ? '' : (ctx.state.draft || '').trim();
  if (!clipboard && !prompt) {
    ctx.computed.result = '请先输入任务内容。';
    return;
  }
  ctx.computed.result = '正在提交任务…';
  ctx.computed.sendId = nextId(ctx.computed, 'send');
  ctx.computed.sendUntil = ctx.env.nowMs + 20000;
  // DeskBox interpolates action bodies. Encode dollar signs as JSON escapes
  // so a literal template in a prompt survives the host's interpolation pass.
  const body = JSON.stringify(clipboard ? { provider } : { provider, prompt }).replace(/\$/g, '\\u0024');
  ctx.dispatch({
    type: 'http.request', id: ctx.computed.sendId, method: 'POST', timeoutMs: 15000,
    url: clipboard ? 'http://127.0.0.1:4318/api/ai/send-clipboard' : 'http://127.0.0.1:4318/api/ai/send',
    headers: { 'Content-Type': 'application/json' },
    body, onComplete: 'onHttpResponse',
  });
}

export function sendCodex(ctx) { send(ctx, 'codex'); }
export function sendClipboard(ctx) { send(ctx, 'codex', true); }
export function sendAntigravity(ctx) { send(ctx, 'antigravity'); }

export function onHttpResponse(ctx, res) {
  onTick(ctx);
  if (!res?.id) return;
  if (res.id === ctx.computed.previewId) return showSessions(ctx.computed, res);
  if (res.id !== ctx.computed.sendId) return;
  ctx.computed.sendId = '';
  const status = res.data?.status;
  if (!res.ok) {
    ctx.computed.result = unconfirmed;
  } else if (status === 'not_configured') {
    ctx.computed.result = '请先在工作台配置 Antigravity 连接。';
  } else if (status === 'running' || status === 'completed') {
    ctx.computed.result = status === 'running' ? '任务已启动。' : '已创建会话。';
    ctx.dispatch({ type: 'source.refresh', targetId: 'overview' });
  } else {
    ctx.computed.result = '任务未能启动，请检查工作台中的服务状态。';
  }
}
