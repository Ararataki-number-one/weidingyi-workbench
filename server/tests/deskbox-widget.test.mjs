import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import * as widget from '../../integrations/deskbox/weidingyi-workbench/logic.js';
import * as telemetry from '../../integrations/deskbox/weidingyi-telemetry/logic.js';

const root = new URL('../../integrations/deskbox/weidingyi-workbench/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', root), 'utf8'));
const telemetryRoot = new URL('../weidingyi-telemetry/', root);
const telemetryManifest = JSON.parse(readFileSync(new URL('manifest.json', telemetryRoot), 'utf8'));
const overview = {
  ai: { active: 2, runningJobs: 1 }, cpu: { percent: 13.7 }, memory: { percent: 52 },
  network: { rxBps: 1048576, txBps: 2560 }, tunnel: { running: true, ready: false },
};
const rows = [
  { provider: 'codex', status: 'running', title: '修复\n构建\u202e', preview: 'private body' },
  { provider: 'antigravity', status: 'idle', title: '✨'.repeat(41) + '🎯'.repeat(10) },
  { provider: 'codex', status: 'idle', id: 'private id', title: 'private id' },
  { provider: 'codex', status: 'running', title: 'outside limit' },
];

function host() {
  const actions = [];
  const ctx = { computed: {}, state: { ...manifest.state }, env: { nowMs: 100000 },
    dispatch: action => actions.push(action) };
  widget.onInit(ctx);
  return { ctx, actions, view: ctx.computed };
}

// The subset used here follows the pinned DeskBox CustomWidgetManifestParser.Nodes,
// CustomWidgetActionDispatcher, and CustomWidgetJobBus. No checkout or network required.
test('DeskBox package uses a connected flat native tree with supported fields and actions', () => {
  assert.deepEqual(readdirSync(root).sort(), ['logic.js', 'manifest.json']);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.id, 'weidingyi.workbench');
  assert.equal(manifest.version, '0.5.0');
  assert.match(manifest.elements.shortcut.text, /Alt \+ Space/);
  assert.deepEqual(manifest.capabilities, ['http-and-rss-feeds', 'script-sandbox', 'interactive-http']);
  assert.deepEqual(manifest.state, { draft: '' });
  assert.deepEqual(manifest.sources, [{ id: 'overview', type: 'httpJson',
    url: 'http://127.0.0.1:4318/api/widgets/overview', intervalMs: 15000 }]);
  assert.equal(manifest.script.entry, 'logic.js');
  assert.ok(manifest.script.tickIntervalMs >= 1000 && manifest.script.tickIntervalMs <= 3000);
  for (const name of ['onInit', 'onTick', 'onSourceData', 'onHttpResponse']) {
    assert.equal(typeof widget[name], 'function');
  }

  checkTree(manifest, widget, host().view, ['http://127.0.0.1:4318/']);
});

function checkTree(manifest, widget, view, urls) {
  const fields = {
    Stack: 'spacing padding children', Grid: 'columns spacing children', Divider: '',
    ProgressBar: 'value max color',
    Text: 'style text color maxLines wrapText', Badge: 'variant tone text',
    List: 'items itemTemplate variant spacing maxItems', Input: 'bind placeholder',
    Button: 'text variant enabled tooltip onClick',
  };
  const seen = new Set();
  function checkNode(id) {
    const node = manifest.elements[id];
    assert.ok(node && Object.hasOwn(fields, node.type), id);
    assert.ok(!seen.has(id), 'cycle or reused widget element ' + id);
    seen.add(id);
    const allowed = ['type', 'when', 'column', 'horizontalAlignment', 'verticalAlignment',
      ...fields[node.type].split(' ')];
    for (const field of Object.keys(node)) assert.ok(allowed.includes(field), id + '.' + field);
    if (node.type === 'Grid') {
      assert.equal(node.columns.split(',').length, node.children.length);
      node.children.forEach((child, index) => assert.equal(manifest.elements[child].column, index));
    }
    if (node.type === 'Input') assert.equal(node.bind, 'state.draft');
    if (node.type === 'Button') {
      const action = node.onClick;
      if (action.type === 'script.run') assert.equal(typeof widget[action.fn], 'function');
      else if (action.type === 'source.refresh') assert.equal(action.targetId, manifest.sources[0].id);
      else {
        assert.ok(urls.includes(action.url));
        assert.deepEqual(action, { type: 'url.open', url: action.url });
      }
    }
    if (node.type === 'List') checkNode(node.itemTemplate);
    node.children?.forEach(checkNode);
  }
  checkNode(manifest.root);
  assert.equal(seen.size, Object.keys(manifest.elements).length);
  for (const [, field] of JSON.stringify(manifest).matchAll(/\$computed\.(\w+)/g)) {
    assert.ok(Object.hasOwn(view, field), 'missing initial projection ' + field);
  }
}

test('DeskBox telemetry is a two-file native capsule with one local read-only source', () => {
  const m = telemetryManifest;
  assert.deepEqual(readdirSync(telemetryRoot).sort(), ['logic.js', 'manifest.json']);
  assert.equal(m.schemaVersion, 1);
  assert.equal(m.id, 'weidingyi.telemetry');
  assert.equal(m.name, 'Undef · 算力与 7 日 Token');
  assert.equal(m.version, '0.5.0');
  assert.deepEqual(m.capabilities, ['http-and-rss-feeds', 'script-sandbox']);
  assert.deepEqual(m.script, { entry: 'logic.js', tickIntervalMs: 0 });
  assert.deepEqual(m.sources, [{ id: 'telemetry', type: 'httpJson',
    url: 'http://127.0.0.1:4318/api/widgets/telemetry', intervalMs: 15000 }]);
  const ctx = { computed: {}, state: {} };
  telemetry.onInit(ctx);
  const urls = ['http://127.0.0.1:4318/#remote', 'http://127.0.0.1:4318/#settings'];
  checkTree(m, telemetry, ctx.computed, urls);
  assert.deepEqual(m.elements.actions.children.map(k => m.elements[k].text), ['刷新', '远程控屏', '机房设置']);
  assert.deepEqual([m.elements.remote.onClick.url, m.elements.settings.onClick.url], urls);
  assert.match(m.capsule.title, /computed.today/);
  assert.match(m.capsule.summary, /computed.cpuText/);
  assert.match(m.capsule.badge, /computed.tunnel/);
  for (const key of ['cpu', 'ram', 'gpu']) assert.equal(m.elements[key + 'Bar'].max, 100);
});

test('DeskBox telemetry projects only usage, service flags and bounded readings', () => {
  const view = {};
  const ctx = { computed: view, state: {} };
  const sample = { ...overview, todayTokens: 12345, weekTokens: 90000, estimatedUsd: 0.01234,
    gpu: { percent: 37.2, available: true }, meshcentral: { ready: true, url: 'private' },
    clipboard: { preview: 'private' } };
  telemetry.onInit(ctx);
  telemetry.onSourceData(ctx, 'overview', sample);
  assert.equal(view.today, '—');
  telemetry.onSourceData(ctx, 'telemetry', JSON.stringify(sample));
  assert.deepEqual([view.today, view.week, view.usd], ['12,345', '90,000', '0.0123']);
  assert.deepEqual([view.cpuText, view.ramText, view.gpuText], ['14%', '52%', '37%']);
  assert.match(view.network, /1\.0 MiB\/s.*2\.5 KiB\/s/);
  assert.equal(view.mesh, 'MeshCentral 就绪');
  assert.equal(view.tunnel, '隧道离线');
  assert.doesNotMatch(JSON.stringify(ctx), /private/);
  telemetry.onSourceData(ctx, 'telemetry', { ...sample, gpu: { percent: null }, tunnel: { ready: true } });
  assert.equal(view.gpuText, '—');
  assert.equal(view.tunnel, '隧道在线');
  for (const input of ['{', null, { ...sample, cpu: { percent: 105 } }, { ...sample, weekTokens: -1 }]) {
    telemetry.onSourceData(ctx, 'telemetry', input);
    assert.equal(view.today, '—');
    assert.equal(view.cpu, 0);
    assert.equal(view.meshTone, 'warning');
    telemetry.onSourceData(ctx, 'telemetry', sample);
  }
  ctx.state.sourceStatus = 'error';
  telemetry.onInit(ctx);
  assert.equal(view.week, '—');
});

test('DeskBox clipboard action delegates explicitly to the Hub without reading clipboard or draft', () => {
  const { ctx, actions, view } = host();
  ctx.state.draft = 'private draft';
  widget.onSourceData(ctx, 'overview', overview);
  assert.equal(view.jobTone, 'accent');
  assert.equal(view.jobs, '运行中 1 项');
  widget[manifest.elements.clipboard.onClick.fn](ctx);
  widget.sendCodex(ctx);
  assert.equal(actions.length, 1);
  const [req] = actions;
  assert.equal(req.url, 'http://127.0.0.1:4318/api/ai/send-clipboard');
  assert.equal(req.method, 'POST');
  assert.deepEqual(JSON.parse(req.body), { provider: 'codex' });
  widget.onHttpResponse(ctx, { id: req.id, ok: true, data: { status: 'running', prompt: 'private' } });
  assert.equal(view.sendId, '');
  assert.doesNotMatch(JSON.stringify([actions, view]), /private/);
});

test('DeskBox automatic hooks project metrics only and fail closed on source errors', () => {
  const { ctx, actions, view } = host();
  assert.match(view.network, /组件设置.*权限与安全/);
  assert.match(view.load, /局域网与本地服务/);
  const legacy = { ...overview, ai: { ...overview.ai, preview: 'private chat' },
    clipboard: { preview: 'private clip' } };
  widget.onSourceData(ctx, 'overview', JSON.stringify(legacy));
  assert.match(view.network, /1\.0 MB\/s.*2\.5 KB\/s/);
  assert.match(view.load, /CPU 14%.*RAM 52%/);
  assert.equal(view.tunnel, '隧道连接中');
  widget.onTick(ctx);
  assert.deepEqual(actions, []);
  assert.equal(view.previewUntil, 0);
  assert.doesNotMatch(JSON.stringify(ctx), /private/);
  for (const invalid of ['{', null, { ...overview, cpu: { percent: 101 } }]) {
    widget.onSourceData(ctx, 'overview', invalid);
    assert.equal(view.tone, 'warning');
    widget.onSourceData(ctx, 'overview', overview);
    assert.match(view.activity, /活跃 AI 2/);
  }
});

test('DeskBox shows at most three titles only after explicit click and purges them on expiry', () => {
  const { ctx, actions, view } = host();
  widget[manifest.elements.preview.onClick.fn](ctx);
  assert.equal(actions.length, 1);
  const req = actions[0];
  assert.deepEqual(req, { type: 'http.request', method: 'GET', id: view.previewId,
    url: 'http://127.0.0.1:4318/api/ai/sessions?limit=3&compact=1',
    timeoutMs: 8000, onComplete: 'onHttpResponse' });
  widget[req.onComplete](ctx, { id: req.id, ok: true, data: { sessions: rows } });
  assert.deepEqual(view.sessions, [
    { title: 'Codex · 修复 构建', status: '运行中', tone: 'accent' },
    { title: 'Antigravity · ' + '✨'.repeat(41) + '🎯', status: '空闲', tone: 'subtle' },
    { title: 'Codex · 未命名会话', status: '空闲', tone: 'subtle' },
  ]);
  assert.deepEqual(ctx.state, { draft: '' });
  assert.doesNotMatch(JSON.stringify(ctx), /private|outside limit/);
  assert.doesNotMatch(JSON.stringify(manifest.capsule), /sessions|preview|\$item/);
  ctx.env.nowMs += 30000;
  widget.onTick(ctx);
  assert.equal(view.previewUntil, 0);
  assert.doesNotMatch(JSON.stringify(ctx), /修复|构建/);
  assert.equal(actions.length, 1);
});

test('DeskBox ignores hidden, stale, malformed and denied preview results', () => {
  const { ctx, actions, view } = host();
  widget.togglePreview(ctx);
  const stale = { id: actions[0].id, ok: true, data: { sessions: rows } };
  widget.togglePreview(ctx);
  widget.togglePreview(ctx);
  widget.onHttpResponse(ctx, stale);
  assert.deepEqual(view.sessions, []);
  widget.onHttpResponse(ctx, { id: actions[1].id, ok: true, data: { sessions: [null, {}] } });
  assert.match(view.previewHint, /异常/);
  widget.togglePreview(ctx);
  widget.togglePreview(ctx);
  ctx.env.nowMs += 10000;
  widget.onTick(ctx);
  assert.match(view.previewHint, /权限/);
  widget.onHttpResponse(ctx, { ...stale, id: actions[2].id });
  assert.deepEqual(view.sessions, []);
  ctx.state.sourceStatus = 'error';
  widget.onInit(ctx);
  assert.equal(view.previewUntil, 0);
});

test('DeskBox sends once per pending task, preserves literal templates and separates GET from POST', () => {
  const { ctx, actions, view } = host();
  widget.sendCodex(ctx);
  assert.equal(actions.length, 0);
  ctx.state.draft = 'test $' + '{state.draft} "quote"\n$5';
  widget.sendCodex(ctx);
  widget.sendAntigravity(ctx);
  assert.equal(actions.length, 1);
  const req = actions[0];
  assert.equal(req.method, 'POST');
  assert.equal(req.url, 'http://127.0.0.1:4318/api/ai/send');
  assert.doesNotMatch(req.body, /\$/);
  assert.deepEqual(JSON.parse(req.body), { provider: 'codex', prompt: ctx.state.draft });
  widget.togglePreview(ctx);
  widget.onHttpResponse(ctx, { id: actions[1].id, ok: true, data: { sessions: [] } });
  assert.match(view.previewHint, /暂无/);
  assert.equal(view.sendId, req.id);
  widget[req.onComplete](ctx, { id: req.id, ok: true, data: { status: 'running' } });
  assert.deepEqual(actions[2], { type: 'source.refresh', targetId: 'overview' });
  widget.sendAntigravity(ctx);
  assert.equal(JSON.parse(actions[3].body).provider, 'antigravity');
  ctx.env.nowMs += 20000;
  widget.onTick(ctx);
  assert.equal(view.sendId, '');
  widget.onHttpResponse(ctx, { id: actions[3].id, ok: true, data: { status: 'completed' } });
  assert.match(view.result, /核实/);
  assert.equal(actions.length, 4);
});
