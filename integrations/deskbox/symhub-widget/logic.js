/* DeskBox performs the HTTP requests. Its offline QuickJS runtime receives
 * response text through these hooks, without browser APIs or Node modules. */
export function onInit(ctx) {
  Object.assign(ctx.computed, {
    activity: 'Waiting for SymHub',
    network: 'Check LocalNetwork access',
    load: '',
    overview: '',
    result: 'Choose a provider to send a prompt.',
  });
}

function speed(n) {
  return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB/s' : (n / 1024).toFixed(1) + ' KB/s';
}

export function onSourceData(ctx, id, raw) {
  const view = ctx.computed;
  try {
    const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (id === 'island') {
      const { ai, network, cpu, memory } = data;
      view.activity = 'Active AI ' + ai.active + '   ·   Running jobs ' + ai.runningJobs;
      view.network = '↓ ' + speed(network.rxBps) + '    ↑ ' + speed(network.txBps);
      view.load = 'CPU ' + Math.round(cpu.percent) + '%    RAM ' + Math.round(memory.percent) + '%';
    } else if (id === 'overview') {
      view.overview = data.deskboxCount + ' boxes   ·   ' + data.upstreamUpdates + ' upstream updates';
    }
  } catch {
    view.activity = 'Check the SymHub service';
  }
}

function send(ctx, provider) {
  const prompt = ctx.state.draft.trim();
  if (!prompt) {
    ctx.computed.result = 'Type a prompt first.';
    return;
  }
  ctx.computed.result = 'Sending to ' + provider + '…';
  ctx.dispatch({
    type: 'http.request', id: 'symhubSend', method: 'POST',
    url: 'http://127.0.0.1:4318/api/ai/send',
    headers: { 'Content-Type': 'application/json' },
    body: { provider, prompt }, onComplete: 'onHttpResponse',
  });
}

export function sendCodex(ctx) { send(ctx, 'codex'); }
export function sendAntigravity(ctx) { send(ctx, 'antigravity'); }

export function onHttpResponse(ctx, response) {
  if (response.id !== 'symhubSend') return;
  const data = response.data || {};
  ctx.computed.result = response.ok ? (data.message || data.status || 'Request received')
    : 'Send failed. Check the Hub and provider.';
}
