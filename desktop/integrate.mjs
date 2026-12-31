// Idempotent, fail-closed edits. Check all anchors before writing any file.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../web/js/', import.meta.url));
const edits = {
  '../../server/config.mjs': [
    [
      "export const defaultDataDir = join(root, 'data');",
      "export const defaultDataDir = process.env.SYMHUB_DATA_DIR || join(root, 'data');",
    ],
  ],
  'app.js': [
    [
      "import { mountIsland } from './island.js';",
      `import { mountIsland } from './island.js';
const isDesktopApp = Boolean(window.__TAURI_INTERNALS__);
const native = isDesktopApp ? import('./native-bridge.js') : null;`,
    ],
    [
      "await api('state/desktop', 'PUT', value, { keepalive: leaving });",
      `if (isDesktopApp) await (await native).saveWeb(value, leaving);
    else await api('state/desktop', 'PUT', value, { keepalive: leaving });`,
    ],
    [
      '(e) => fn(JSON.parse(e.data))',
      `(e) => {
      const data = JSON.parse(e.data);
      if (isDesktopApp) native.then(m => m.forward(name, data));
      fn(data);
    }`,
    ],
    [
      '    mountIsland();',
      `    if (isDesktopApp) {
      $('#island')?.remove();
      (await native).connect(navigate);
    } else mountIsland();`,
    ],
    [
      "if ('serviceWorker' in navigator",
      "if (!isDesktopApp && 'serviceWorker' in navigator",
    ],
  ],
  'views.js': [
    [
      'function settings(main) {',
      `function settings(main) {
  const isDesktopApp = Boolean(window.__TAURI_INTERNALS__);
  if (isDesktopApp) import('./native-bridge.js').then(m => m.controls(main));`,
    ],
  ],
  'deskbox.js': [
    [
      "state.boxes = (await api('deskbox/boxes')).boxes;",
      `state.boxes = (await api('deskbox/boxes')).boxes;
  if (window.__TAURI_INTERNALS__) import('./native-bridge.js').then(m => m.syncBoxes());`,
    ],
  ],
};
const changes = [];
for (const [name, pairs] of Object.entries(edits)) {
  const path = resolve(root, name);
  const old = readFileSync(path, 'utf8');
  const nl = old.includes('\r\n') ? '\r\n' : '\n';
  let source = old.replaceAll('\r\n', '\n');
  for (const [before, after] of pairs) {
    if (source.includes(after)) continue;
    if (source.split(before).length !== 2)
      throw Error(
        name + ' 无法唯一定位 ' + before + '，请参照 INTEGRATION_PATCH.md',
      );
    source = source.replace(before, () => after);
  }
  const result = source.replaceAll('\n', nl);
  if (result !== old) changes.push([path, result]);
}
if (!process.argv.includes('--check'))
  for (const [path, result] of changes) writeFileSync(path, result);
console.log('需要接入的文件数', changes.length);
