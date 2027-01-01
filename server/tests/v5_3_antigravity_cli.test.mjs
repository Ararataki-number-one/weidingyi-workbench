import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../index.mjs';

async function waitFor(predicate, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise(r => setTimeout(r, 40));
  }
  throw new Error('Timed out waiting for condition');
}

test('Antigravity agy CLI live send, stream-json parsing, native --resume, dual-brain listing, and models API', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'undef-agy-cli-'));
  const dataDir = join(dir, 'data');
  const codexHome = join(dir, 'codex');
  const agHome = join(dir, 'ag-app');
  const agCliHome = join(dir, 'ag-cli');
  const argsLog = join(dir, 'agy-calls.jsonl');
  const fakeAgy = join(dir, 'fake-agy.mjs');

  for (const d of [dataDir, codexHome, agHome, agCliHome]) await mkdir(d, { recursive: true });

  // Seed one Desktop App session and one CLI session to verify dual-brain discovery
  const appLogs = join(agHome, 'brain', 'app-conv-1', '.system_generated', 'logs');
  await mkdir(appLogs, { recursive: true });
  await writeFile(join(appLogs, 'transcript.jsonl'), JSON.stringify({
    type: 'USER_INPUT', created_at: '2026-01-01T00:00:00Z', content: '<USER_REQUEST>\nDesktop prompt\n</USER_REQUEST>',
  }) + '\n');

  const cliLogs = join(agCliHome, 'brain', 'cli-conv-1', '.system_generated', 'logs');
  await mkdir(cliLogs, { recursive: true });
  await writeFile(join(cliLogs, 'transcript.jsonl'), JSON.stringify({
    type: 'USER_INPUT', created_at: '2026-01-02T00:00:00Z', content: 'CLI native thread',
  }) + '\n');

  await writeFile(fakeAgy, `
    import { appendFileSync } from 'node:fs';
    const args = process.argv.slice(2);
    if (args[0] === '--version') { console.log('1.6.4'); process.exit(0); }
    if (args[0] === 'models') {
      console.log('gemini-4-neon-high\\tGemini Neon (High)');
      console.log('claude-opus-5-5-medium\\tClaude Opus 5.5 (Medium)');
      process.exit(0);
    }
    appendFileSync(${JSON.stringify(argsLog)}, JSON.stringify(args) + '\\n');
    const resumeIdx = args.indexOf('--resume');
    const convId = resumeIdx >= 0 ? args[resumeIdx + 1] : 'cli-conv-new';
    console.log(JSON.stringify({ event: 'init', conversation_id: convId, init: { model: 'gemini-4-neon-high' } }));
    console.log(JSON.stringify({ event: 'step_update', step_update: { conversation_id: convId, text_delta: 'Hello ' } }));
    console.log(JSON.stringify({ event: 'step_update', step_update: { conversation_id: convId, text_delta: 'from agy!' } }));
    console.log(JSON.stringify({ event: 'result', result: { conversation_id: convId, status: 'SUCCESS', response: 'Hello from agy!' } }));
  `);

  const server = createServer({
    dataDir, codexHome, antigravityHome: agHome, antigravityCliHome: agCliHome,
    agyExecutable: fakeAgy, background: false,
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';

  // 1. Models API & auto-connected CLI status
  const models = await (await fetch(base + 'ai/models')).json();
  assert.equal(models.connection.connected, true);
  assert.equal(models.connection.mode, 'cli');
  assert.equal(models.connection.cliVersion, '1.6.4');
  assert.ok(models.antigravity.some(m => m.id === 'gemini-4-neon-high'));
  assert.ok(models.antigravity.some(m => m.id === 'claude-opus-5-5-medium'));

  // 2. Dual-brain listing sees both Desktop App and CLI sessions
  const list = await (await fetch(base + 'ai/sessions?provider=antigravity')).json();
  assert.equal(list.antigravity.connected, true);
  assert.equal(list.antigravity.mode, 'cli');
  const ids = list.sessions.map(s => s.id);
  assert.ok(ids.includes('app-conv-1') && ids.includes('cli-conv-1'));

  // 3. New send with model streams output and resolves new conversation_id
  const sent1 = await (await fetch(base + 'ai/send', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'antigravity', model: 'gemini-4-neon-high', prompt: 'Hi AG' }),
  })).json();
  assert.equal(sent1.mode, 'cli');
  assert.ok(sent1.jobId);
  const done1 = await waitFor(async () => {
    const j = await (await fetch(base + 'ai/jobs/' + sent1.jobId)).json();
    return j.status === 'completed' ? j : null;
  });
  assert.equal(done1.sessionId, 'cli-conv-new');
  assert.equal(done1.output, 'Hello from agy!');

  // 4. Resuming a CLI session passes --resume natively
  const sent2 = await (await fetch(base + 'ai/send', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'antigravity', conversationId: 'cli-conv-1', prompt: 'Continue natively' }),
  })).json();
  await waitFor(async () => {
    const j = await (await fetch(base + 'ai/jobs/' + sent2.jobId)).json();
    return j.status === 'completed' ? j : null;
  });

  const calls = (await readFile(argsLog, 'utf8')).trim().split('\n').map(l => JSON.parse(l));
  assert.equal(calls.length, 2);
  assert.ok(calls[0].includes('--model') && calls[0].includes('gemini-4-neon-high') && calls[0].includes('-p=Hi AG'));
  assert.ok(!calls[0].includes('--resume'));
  assert.ok(calls[1].includes('--resume') && calls[1].includes('cli-conv-1') && calls[1].includes('-p=Continue natively'));
});

test('External session running->idle transition emits ai_session_event SSE and populates island-feed lastEvent', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'undef-session-alert-'));
  const dataDir = join(dir, 'data');
  const codexHome = join(dir, 'codex');
  const agHome = join(dir, 'ag');
  const agLogs = join(agHome, 'brain', 'ext-session-42', '.system_generated', 'logs');
  for (const d of [dataDir, codexHome, agLogs]) await mkdir(d, { recursive: true });

  const transcript = join(agLogs, 'transcript.jsonl');
  const nowIso = new Date().toISOString();
  await writeFile(transcript, [
    JSON.stringify({ type: 'USER_INPUT', created_at: nowIso, content: '<USER_REQUEST>\nRefactor auth\n</USER_REQUEST>' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: nowIso, model: 'gemini-4-neon-high', content: 'All checks passed.' }),
  ].join('\n') + '\n');

  const server = createServer({
    dataDir, codexHome, antigravityHome: agHome, agyExecutable: false, background: false,
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';

  // Seed tracker while session is active (mtime = now -> status: running)
  const initial = await (await fetch(base + 'widgets/island-feed')).json();
  assert.equal(initial.ai.antigravity, 1);

  // Open SSE stream
  const sse = await fetch(base + 'events', { signal: AbortSignal.timeout(8000) });
  const received = [];
  const readerPromise = (async () => {
    let buf = '';
    for await (const text of sse.body.pipeThrough(new TextDecoderStream())) {
      const blocks = (buf + text).split('\n\n');
      buf = blocks.pop();
      for (const block of blocks) {
        if (!block.startsWith('event: ai_session_event\n')) continue;
        received.push(JSON.parse(block.split('data: ')[1]));
        return;
      }
    }
  })();

  // Backdate transcript > 120s so session transitions running -> idle
  const oldTime = new Date(Date.now() - 180_000);
  await writeFile(transcript, [
    JSON.stringify({ type: 'USER_INPUT', created_at: oldTime.toISOString(), content: '<USER_REQUEST>\nRefactor auth\n</USER_REQUEST>' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: oldTime.toISOString(), model: 'gemini-4-neon-high', content: 'All checks passed.' }),
  ].join('\n') + '\n');
  await utimes(transcript, oldTime, oldTime);

  // Trigger a fresh session refresh (maxAge=0 via /api/ai/sessions)
  await fetch(base + 'ai/sessions');
  await readerPromise;

  assert.equal(received.length, 1);
  assert.equal(received[0].provider, 'antigravity');
  assert.equal(received[0].sessionId, 'ext-session-42');
  assert.equal(received[0].status, 'completed');
  assert.equal(received[0].title, 'Refactor auth');
  assert.match(received[0].preview, /All checks passed/);

  const feed = await (await fetch(base + 'widgets/island-feed')).json();
  assert.equal(feed.lastEvent.provider, 'antigravity');
  assert.equal(feed.lastEvent.sessionId, 'ext-session-42');
  assert.equal(feed.lastEvent.status, 'completed');
});
