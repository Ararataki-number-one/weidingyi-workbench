function offline(view) {
  view.today = view.week = view.usd = '—';
  view.cpu = view.ram = view.gpu = 0;
  view.cpuText = view.ramText = view.gpuText = '—';
  view.network = 'Undef 离线 · 请检查本机服务与权限';
  view.tunnel = '隧道未知';
  view.mesh = 'MeshCentral 未知';
  view.tunnelTone = view.meshTone = 'warning';
}

export function onInit(ctx) {
  if (!ctx.computed.network || ['error', 'auth_required'].includes(ctx.state.sourceStatus)) {
    offline(ctx.computed);
  }
}

function speed(bytes) {
  if (bytes < 1024) return Math.round(bytes) + ' B/s';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KiB/s';
  return (bytes / 1048576).toFixed(1) + ' MiB/s';
}

function percent(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100;
}

function tokens(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function onSourceData(ctx, sourceId, rawText) {
  if (sourceId !== 'telemetry') return;
  const view = ctx.computed;
  try {
    const data = typeof rawText === 'string' ? JSON.parse(rawText) : rawText;
    const { todayTokens, weekTokens, estimatedUsd, cpu, memory, network, tunnel, meshcentral: mesh } = data;
    const gpu = data.gpu?.available === false ? null : data.gpu?.percent;
    if (![todayTokens, weekTokens].every(n => Number.isSafeInteger(n) && n >= 0) ||
        ![estimatedUsd, network.rxBps, network.txBps].every(n => Number.isFinite(n) && n >= 0) ||
        !percent(cpu.percent) || !percent(memory.percent) ||
        typeof tunnel.ready !== 'boolean' || typeof mesh.ready !== 'boolean') return offline(view);

    view.today = tokens(todayTokens);
    view.week = tokens(weekTokens);
    view.usd = estimatedUsd.toFixed(4);
    view.cpu = cpu.percent;
    view.ram = memory.percent;
    view.gpu = percent(gpu) ? gpu : 0;
    view.cpuText = Math.round(view.cpu) + '%';
    view.ramText = Math.round(view.ram) + '%';
    view.gpuText = percent(gpu) ? Math.round(gpu) + '%' : '—';
    view.network = '↓ ' + speed(network.rxBps) + '    ↑ ' + speed(network.txBps);
    view.tunnel = tunnel.ready ? '隧道在线' : '隧道离线';
    view.tunnelTone = tunnel.ready ? 'emerald' : 'subtle';
    view.mesh = mesh.ready ? 'MeshCentral 就绪' : 'MeshCentral 离线';
    view.meshTone = mesh.ready ? 'emerald' : 'subtle';
  } catch {
    offline(view);
  }
}
