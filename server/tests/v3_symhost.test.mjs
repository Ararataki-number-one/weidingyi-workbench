import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, appendFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../index.mjs';
import { createMediaAdapter } from '../adapters/media.mjs';
import { createWeatherAdapter } from '../adapters/weather.mjs';

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'cockpit-'));
  const server = createServer({ dataDir: dir, codexHome: dir, antigravityHome: dir, background: false, ...options });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const request = (path, body, headers) => fetch(base + path, {
    method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body),
  });
  return { dir, request, json: async (...args) => (await request(...args)).json() };
}

test('All cockpit routes enforce pairing off loopback', async t => {
  const { request, json } = await fixture(t);
  const headers = { 'X-Forwarded-For': '192.0.2.17' };
  for (const route of ['ai/usage/7d', 'media/now-playing', 'weather', 'media/control']) {
    const body = route === 'media/control' ? { action: 'prev' } : undefined;
    assert.equal((await request(route, body, headers)).status, 401);
  }
  headers.Authorization = 'Bearer ' + (await json('auth/pairing')).token;
  assert.equal((await request('ai/usage/7d', undefined, headers)).status, 200);
});

test('SMTC shares concurrent reads, caches, validates controls and invalidates on change', async t => {
  let reads = 0;
  const actions = [];
  const { request, json } = await fixture(t, { mockMedia: {
    async nowPlaying() {
      reads++;
      await new Promise(resolve => setTimeout(resolve, 40));
      return { available: true, playing: true, title: '测试', album: 'Album', volume: 25 };
    },
    control(body) { actions.push(body); return true; },
  } });
  const read = () => json('media/now-playing');
  await Promise.all([read(), read(), read()]);
  assert.equal((await read()).title, '测试');
  assert.equal(reads, 1);
  for (const body of [{}, { action: 'toString' }, { action: 'next', volume: 10 }, { action: 'prev', extra: true },
    ...[undefined, -1, 101, 1.2, '40', null].map(volume => ({ action: 'volume', volume }))])
    assert.equal((await request('media/control', body)).status, 400);
  const valid = ['play_pause', 'next', 'prev'].map(action => ({ action }))
    .concat([0, 100].map(volume => ({ action: 'volume', volume })));
  for (const body of valid) assert.equal((await json('media/control', body)).ok, true);
  assert.deepEqual(actions, valid);
  await read();
  assert.equal(reads, 2);
});

test('Media and weather expire independently after two seconds and fifteen minutes', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let reads = 0, fetches = 0;
  const { nowPlaying } = createMediaAdapter({ mockMedia: () => ({ available: true, positionSec: ++reads }) });
  const { weather } = createWeatherAdapter({ mockFetch: async () => {
    const time = '2026-01-01T10:00';
    return Response.json({
      current: { time, temperature_2m: ++fetches },
      hourly: { time: [time], temperature_2m: [12] },
      daily: { time: [time.slice(0, 10)], temperature_2m_min: [8], temperature_2m_max: [14] },
    });
  } });
  assert.equal((await nowPlaying()).positionSec, 1);
  assert.equal((await weather()).temperature, 1);
  t.mock.timers.tick(1999);
  assert.equal((await nowPlaying()).positionSec, 1);
  t.mock.timers.tick(1);
  assert.equal((await nowPlaying()).positionSec, 2);
  t.mock.timers.tick(897999);
  assert.equal((await weather()).temperature, 1);
  t.mock.timers.tick(1);
  assert.equal((await weather()).temperature, 2);
});

test('Offline adapters return stable data without contacting live services', async t => {
  const offline = async () => { throw Error('offline'); };
  const { json, request } = await fixture(t, { mockMedia: offline, mockFetch: offline });
  assert.deepEqual(await json('media/now-playing'), {
    available: false, playing: false, title: '', artist: '', positionSec: 0, durationSec: 0, volume: 65,
  });
  const weather = await json('weather');
  assert.equal(weather.offline, true);
  assert.equal(weather.temperature, null);
  assert.deepEqual(weather.hourly, []);
  assert.deepEqual(weather.daily, []);
  for (const q of ['lat=22', 'lon=0', 'lat=91&lon=5', 'lat=NaN&lon=2', 'lat=1&lon=-190'])
    assert.equal((await request('weather?' + q)).status, 400);
});

test('Weather geocodes once, passes a deadline, and returns six hours and days', async t => {
  const calls = [];
  const days = Array.from({ length: 6 }, (_, i) => '2026-01-0' + (i + 1));
  const times = Array.from({ length: 30 }, (_, i) => days[Math.floor(i / 24)] + 'T' + String(i % 24).padStart(2, '0') + ':00');
  const { json } = await fixture(t, { mockFetch: async (url, { signal }) => {
    assert.ok(signal instanceof AbortSignal);
    calls.push(new URL(url));
    if (url.includes('geocoding')) return Response.json({ results: [{ latitude: 31, longitude: 121 }] });
    return Response.json({
      current: { time: days[0] + 'T22:15', temperature_2m: 18, weather_code: 2, relative_humidity_2m: 50,
        apparent_temperature: 17, wind_speed_10m: 8, precipitation: 0 },
      hourly: { time: times, temperature_2m: times.map(() => 18), uv_index: times.map(() => 0),
        precipitation: times.map(() => 0.5), precipitation_probability: times.map(() => 60) },
      daily: { time: days, temperature_2m_min: days.map(() => 13), temperature_2m_max: days.map(() => 20),
        sunrise: days.map(d => d + 'T06:00'), sunset: days.map(d => d + 'T17:00') },
    });
  } });
  const w = await json('weather?city=上海');
  assert.deepEqual(await json('weather?city=上海'), w);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].searchParams.get('longitude'), '121');
  assert.equal(w.hourly.length, 6);
  assert.equal(w.hourly[0].precipitation, 0.5);
  assert.equal(w.hourly[0].precipitationProbability, 60);
  assert.equal(w.hourly.at(-1).time, times[27]);
  assert.equal(w.daily.length, 6);
  assert.equal(w.text, '多云');
  assert.equal(w.uv, 0);
  assert.equal(w.sunrise, days[0] + 'T06:00');
  assert.equal((await json('weather?lat=0&lon=0')).available, true);
  assert.equal(calls.length, 3);
});

test('Seven local dates use Codex deltas and per-message Antigravity usage without double counting', async t => {
  const { dir, json } = await fixture(t);
  const now = new Date();
  const at = offset => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12).toISOString();
  const event = (offset, total_tokens) => ({ timestamp: at(offset), type: 'event_msg',
    payload: { type: 'token_count', info: { total_token_usage: { total_tokens } } } });
  const write = async (path, name, rows) => {
    await mkdir(path, { recursive: true });
    await writeFile(join(path, name), rows.map(r => JSON.stringify(r)).join('\n') + '\n{');
  };
  await write(join(dir, 'sessions'), 'rollout-example.jsonl', [
    { type: 'session_meta', payload: { id: 'one' } }, event(-7, 10), event(-6, 60), event(-6, 60),
    { timestamp: at(0), type: 'token_usage_record',
      payload: { thread_token_usage: { input_tokens: 65, output_tokens: 5, cached_input_tokens: 30 } } },
  ]);
  await write(join(dir, 'brain', 'one', '.system_generated', 'logs'), 'transcript.jsonl',
    [-1, 0, 0].map(i => ({ type: 'PLANNER_RESPONSE', created_at: at(i), input_tokens: 5, output_tokens: 2 })));
  const usage = await json('ai/usage/7d');
  assert.deepEqual(usage.days.map(d => d.tokens), [50, 0, 0, 0, 0, 7, 24]);
  assert.deepEqual(usage.days.map(d => d.sessions), [1, 0, 0, 0, 0, 1, 2]);
  assert.equal(usage.todayTokens, 24);
  assert.equal(usage.weekTokens, 81);
  assert.equal(usage.estimatedUsd, 0.000024);
  assert.deepEqual(await json('ai/usage/7d'), usage);
  await appendFile(join(dir, 'sessions', 'rollout-example.jsonl'), '\n' + JSON.stringify(event(0, 78)));
  const updated = await json('ai/usage/7d');
  assert.equal(updated.todayTokens, 32);
  assert.equal(updated.weekTokens, 89);
  assert.equal(updated.days.at(-1).sessions, 2);
});
