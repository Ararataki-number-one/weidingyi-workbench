import os from 'node:os';
import path from 'node:path';
import { statfs } from 'node:fs/promises';
import { runPowerShell, validateSidecarUrl } from './remote.mjs';

const percent = value => Math.round(Math.max(0, Math.min(100, value)) * 10) / 10;
const number = value => Number.isFinite(Number(value)) ? Number(value) : 0;

function nativeCollector() {
  let previous;
  return function sample() {
    const cpus = os.cpus();
    let total = 0, idle = 0;
    for (const { times } of cpus) {
      total += times.user + times.nice + times.sys + times.idle + times.irq;
      idle += times.idle;
    }
    // The first reading uses the average since boot until we have a delta.
    const elapsed = total - (previous?.total ?? 0);
    const idleDelta = idle - (previous?.idle ?? 0);
    const usage = elapsed > 0 ? percent(100 * (1 - idleDelta / elapsed)) : previous?.usage ?? 0;
    previous = { total, idle, usage };
    const ram = os.totalmem(), free = os.freemem();
    return {
      source: 'native', hostname: os.hostname(), platform: os.platform(), uptime: os.uptime(),
      cpu: { percent: usage, cores: cpus.length, model: cpus[0]?.model ?? null },
      memory: { total: ram, used: ram - free, free, percent: percent(100 * (ram - free) / ram) },
      updatedAt: new Date().toISOString(),
    };
  };
}

// One background process per sample. Network counters are cumulative bytes,
// keyed by NIC, so disconnects and counter resets cannot create a speed spike.
const windowsScript = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$net = @(foreach ($nic in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
  if ($nic.OperationalStatus -eq 'Up' -and $nic.NetworkInterfaceType -ne 'Loopback') {
    $counters = $nic.GetIPStatistics()
    if ($counters) { @{ id=$nic.Id; rx=$counters.BytesReceived; tx=$counters.BytesSent } }
  }
})
$sampleTime = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$disks = @(foreach ($drive in [IO.DriveInfo]::GetDrives()) {
  if ($drive.DriveType -eq 'Fixed' -and $drive.IsReady) {
    @{ name=$drive.Name; total=$drive.TotalSize; free=$drive.TotalFreeSpace }
  }
})
$processes = @(Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 10 |
  ForEach-Object { @{ pid=$_.Id; name=$_.ProcessName; memory=$_.WorkingSet64; cpuTime=$_.CPU } })
$gpu = $null
$tool = Join-Path $env:SystemRoot 'System32\nvidia-smi.exe'
if (!(Test-Path -LiteralPath $tool)) {
  $tool = Join-Path $env:ProgramFiles 'NVIDIA Corporation\NVSMI\nvidia-smi.exe'
}
if (Test-Path -LiteralPath $tool) {
  $gpu = & $tool --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader,nounits 2>$null | Select-Object -First 1
}
@{ time=$sampleTime; network=$net; disks=$disks; processes=$processes; gpu=$gpu } | ConvertTo-Json -Depth 4 -Compress
`;

function disk(item) {
  const total = number(item.total ?? item.size);
  const free = number(item.free ?? (total - number(item.used)));
  const used = number(item.used ?? (total - free));
  return { name: item.mnt_point || item.device_name || item.name, total, free, used,
    percent: percent(item.percent ?? (total ? used * 100 / total : 0)) };
}

function windowsDetails(data, previous, cores) {
  const seconds = (data.time - previous?.time) / 1000;
  let rxBps = 0, txBps = 0;
  if (seconds > 0) {
    for (const nic of data.network) {
      const prior = previous.network.find(item => item.id === nic.id);
      if (!prior) continue;
      rxBps += Math.max(0, nic.rx - prior.rx) / seconds;
      txBps += Math.max(0, nic.tx - prior.tx) / seconds;
    }
  }
  const topProcesses = data.processes.map(({ pid, name, memory, cpuTime }) => {
    const prior = previous?.processes.find(item => item.pid === pid && item.name === name);
    const cpu = seconds > 0 && prior?.cpuTime != null && cpuTime != null
      ? percent((cpuTime - prior.cpuTime) * 100 / seconds / cores) : null;
    return { pid, name, memory, cpu };
  });
  let gpu = null;
  if (typeof data.gpu === 'string') {
    const [name, usage, used, total, temperature] = data.gpu.trim().split(/,\s*/);
    if (Number.isFinite(Number(usage))) {
      gpu = { name, percent: percent(usage), memoryUsed: number(used) * 1048576,
        memoryTotal: number(total) * 1048576, temperature: Number(temperature) || null };
    }
  }
  return {
    network: { rxBps: Math.round(rxBps), txBps: Math.round(txBps) },
    disks: data.disks.map(disk), topProcesses, gpu,
  };
}

async function glancesSample(value, port, native, signal) {
  const base = validateSidecarUrl(value, port);
  const results = await Promise.allSettled(['quicklook', 'mem', 'fs', 'network', 'processlist'].map(async key => {
    const url = new URL(base);
    url.pathname = base.pathname.replace(/\/$/, '') + '/api/4/' + key;
    const response = await fetch(url, { signal, redirect: 'error' });
    if (!response.ok) { await response.body?.cancel(); throw new Error('Unavailable Glances plugin'); }
    return response.json();
  }));
  const [quick, mem, fs, network, processes] = results.map(result => result.value);
  const cpu = quick?.cpu?.total ?? quick?.cpu;
  if (!Number.isFinite(cpu) || !Number.isFinite(mem?.percent)) return null;
  const metrics = { ...native, source: 'glances', cpu: { ...native.cpu, percent: percent(cpu),
    model: quick.cpu_name || native.cpu.model, cores: quick.cpu_log_core || native.cpu.cores },
    memory: { total: number(mem.total), used: number(mem.used), free: number(mem.available ?? mem.free),
      percent: percent(mem.percent) } };
  if (Array.isArray(fs)) metrics.disks = fs.map(disk);
  if (Array.isArray(network)) {
    let rxBps = 0, txBps = 0;
    for (const nic of network) {
      if (/^(lo\d*|loopback.*)$/i.test(nic.interface_name)) continue;
      const dt = number(nic.time_since_update) || 1;
      rxBps += number(nic.bytes_recv_rate_per_sec ?? nic.rx ?? nic.bytes_recv / dt);
      txBps += number(nic.bytes_sent_rate_per_sec ?? nic.tx ?? nic.bytes_sent / dt);
    }
    metrics.network = { rxBps: Math.round(rxBps), txBps: Math.round(txBps) };
  }
  if (Array.isArray(processes)) {
    metrics.topProcesses = processes.sort((a, b) => number(b.cpu_percent) - number(a.cpu_percent))
      .slice(0, 10).map(item => ({ pid: item.pid, name: item.name, cpu: number(item.cpu_percent),
        memory: number(item.memory_info?.rss ?? item.memory_info?.[0] ?? item.memory_rss) }));
  }
  return metrics;
}

export function createSystemAdapter({ config = {}, getPort = () => config.port, background = true } = {}) {
  const sample = nativeCollector();
  let native = { ...sample(), network: { rxBps: 0, txBps: 0 }, disks: [], topProcesses: [], gpu: null };
  let cached = native, previous, pending;
  const lifetime = new AbortController();

  async function refreshNative() {
    if (process.platform === 'win32') {
      const result = await runPowerShell(windowsScript, { timeoutMs: 4500, signal: lifetime.signal });
      if (lifetime.signal.aborted) return;
      if (result.exitCode === 0 && !result.timedOut && !result.truncated) {
        const data = JSON.parse(result.stdout);
        const details = windowsDetails(data, previous, native.cpu.cores || 1);
        previous = data;
        native = { ...native, ...details };
        return;
      }
    }
    const name = path.parse(process.cwd()).root;
    const { blocks, bsize, bavail } = await statfs(name);
    native = { ...native, disks: [disk({ name, total: blocks * bsize, free: bavail * bsize })] };
  }

  async function collect() {
    const url = config.sidecars?.glancesUrl;
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(1800)]);
    const [glances] = await Promise.all([
      url ? glancesSample(url, getPort(), native, signal).catch(() => null) : null,
      refreshNative().catch(() => {}), // Keep the last sample if a Windows counter is unavailable.
    ]);
    native = { ...native, ...sample() };
    cached = glances && config.sidecars.glancesUrl === url ? { ...glances, gpu: native.gpu } : native;
    return cached;
  }

  function refresh() {
    if (lifetime.signal.aborted) return Promise.resolve(cached);
    pending ??= collect().finally(() => { pending = null; });
    return pending;
  }

  const timers = [];
  if (background) {
    const poll = () => refresh().catch(() => {});
    poll();
    timers.push(setInterval(poll, 5000).unref());
    timers.push(setInterval(() => {
      native = { ...native, ...sample() };
      if (cached.source === 'native') cached = native;
    }, 1000).unref());
  }

  function close() {
    lifetime.abort();
    timers.forEach(clearInterval);
  }

  function smokeTest() {
    const passed = Number.isFinite(cached.cpu.percent) && cached.memory.total > 0 &&
      Number.isFinite(cached.network.rxBps) && Number.isFinite(cached.network.txBps);
    return { passed, status: passed ? 'ok' : 'degraded', detail: cached.source + ' on ' + cached.platform };
  }

  return { getMetrics: () => cached, refresh, close, smokeTest };
}
