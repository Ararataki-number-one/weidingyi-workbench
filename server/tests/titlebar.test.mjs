import assert from 'node:assert/strict';
import test from 'node:test';
import { followTitlebar } from '../../web/js/titlebar.js';

function fixture(setDark = async () => {}) {
  let theme = 'obsidianDark', layout;
  const scheme = new EventTarget(), contrast = new EventTarget();
  const calls = [], errors = [];
  const change = (target, matches) => {
    target.matches = matches;
    target.dispatchEvent(new Event('change'));
  };
  followTitlebar({
    getTheme: () => theme,
    onLayout: callback => { layout = callback; },
    setDark: dark => { calls.push(dark); return setDark(dark); },
    onError: error => errors.push(error),
    media: query => query.includes('forced-colors') ? contrast : scheme,
  });
  return {
    calls, errors,
    choose(value) { theme = value; layout(); },
    system(dark) { change(scheme, dark); },
    highContrast(active) { change(contrast, active); },
  };
}

test('Titlebar follows initial, saved and system themes and releases high contrast colors', () => {
  const ui = fixture();
  assert.deepEqual(ui.calls, [true]);
  ui.choose('obsidianDark');
  ui.choose('defaultLight');
  ui.choose('warmStudio');
  ui.system(true);
  ui.choose('system');
  ui.system(false);
  ui.system(true);
  ui.highContrast(true);
  ui.choose('obsidianDark');
  ui.highContrast(false);
  assert.deepEqual(ui.calls, [true, false, false, true, false, true, false, true]);
  assert.deepEqual(ui.errors, []);
});

test('Titlebar retries failed IPC but ignores stale failures after a newer theme', async () => {
  const pending = Promise.withResolvers();
  const ui = fixture(() => pending.promise);
  ui.choose('warmStudio');
  pending.reject(new Error('unavailable'));
  await Promise.resolve();
  assert.equal(ui.errors.length, 1);
  ui.choose('warmStudio');
  await Promise.resolve();
  assert.deepEqual(ui.calls, [true, false, false]);
  assert.equal(ui.errors.length, 2);
});
