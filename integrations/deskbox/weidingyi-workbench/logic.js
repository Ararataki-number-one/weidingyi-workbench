// QuickJS only projects host data. DeskBox owns polling, permissions and POSTs.
function offline(view) {
  view.activity = 'Undef · 离线';
  view.network = '请检查本地服务与网络权限';
  view.load = 'CPU —     RAM —';
  view.tunnel = '隧道未知';
  view.tone = 'warning';
}

export function onInit(ctx) {
  const view = ctx.computed;
  if (!view.activity || ctx.state.sourceStatus === 'error' || ctx.state.sourceStatus === 'auth_required') {
    offline(view);
  }
  if (!view.result) view.result = '选择发送目标后立即提交任务。';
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
    view.activity = '活跃 AI ' + ai.active + '   ·   运行中 ' + ai.runningJobs + ' 项';
    view.network = '↓ ' + speed(network.rxBps) + '    ↑ ' + speed(network.txBps);
    view.load = 'CPU ' + Math.round(cpu.percent) + '%     RAM ' + Math.round(memory.percent) + '%';
    view.tunnel = tunnel.ready ? '隧道在线' : tunnel.running ? '隧道连接中' : '隧道离线';
    view.tone = tunnel.ready ? 'emerald' : 'subtle';
  } catch {
    offline(view);
  }
}

function send(ctx, provider) {
  const prompt = (ctx.state.draft || '').trim();
  if (!prompt) {
    ctx.computed.result = '请先输入任务内容。';
    return;
  }
  ctx.computed.result = '正在提交任务…';
  // DeskBox interpolates action bodies. Encode dollar signs as JSON escapes
  // so a literal template in a prompt survives the host's interpolation pass.
  const body = JSON.stringify({ provider, prompt }).replace(/\$/g, '\\u0024');
  ctx.dispatch({
    type: 'http.request', id: 'sendTask', method: 'POST',
    url: 'http://127.0.0.1:4318/api/ai/send',
    headers: { 'Content-Type': 'application/json' },
    body, onComplete: 'onHttpResponse',
  });
}

export function sendCodex(ctx) { send(ctx, 'codex'); }
export function sendAntigravity(ctx) { send(ctx, 'antigravity'); }

export function onHttpResponse(ctx, res) {
  if (res.id !== 'sendTask') return;
  const status = res.data?.status;
  if (!res.ok) {
    ctx.computed.result = '未确认提交结果，请在工作台核实后再重试。';
  } else if (status === 'not_configured') {
    ctx.computed.result = '请先在工作台配置 Antigravity 连接。';
  } else if (status === 'running' || status === 'completed') {
    ctx.computed.result = status === 'running' ? '任务已启动。' : '已创建会话。';
    ctx.dispatch({ type: 'source.refresh', targetId: 'overview' });
  } else {
    ctx.computed.result = '任务未能启动，请检查工作台中的服务状态。';
  }
}
