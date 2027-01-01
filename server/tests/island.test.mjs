import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const source = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const plugin = source('integrations/nodelane-island/weidingyi_island.lua');
const suite = 'server/tests/island-runtime.lua';
const library = 'desktop/src-tauri/engines/island/lua51.dll';

test('Island plugin uses the managed activity channel and existing workbench hash routes', () => {
  assert.match(plugin, /^@id weidingyi-island\r?$/m);
  assert.match(plugin, /^@api 1\r?$/m);
  assert.match(plugin, /^@version 0\.5\.2\r?$/m);
  assert.match(plugin, /^@min_host 0\.4\.15\r?$/m);
  for (const [key, label] of [['show_sessions', '展开卡显示活跃会话'],
    ['alert_on_finish', 'AI 任务完成/异常时弹出灵动岛提醒']]) {
    assert.ok(plugin.replaceAll('\r', '').includes('[' + key + ']\ntype = "toggle"\ndefault = true\nlabel = "' + label + '"'));
  }
  assert.match(plugin, /\[alerts\]\s+kind = "alert"\s+label = "Undef · AI 任务提醒"\s+==\/Channels==/);
  assert.doesNotMatch(plugin, /\b(?:loadstring|dofile|loadfile)\s*\(/);
  assert.match(plugin, /\[default\]\s+kind = "activity"\s+label = "[^"]+"\s+resident = "always"/);
  const routes = [...plugin.matchAll(/shortcut\("([a-z]+)",/g)].map(match => match[1]);
  assert.deepEqual(routes, ['ai', 'overview', 'desktop', 'island', 'remote']);
  const views = source('web/js/views.js').match(/export const views = \{([^}]+)\}/)[1];
  for (const route of routes) assert.match(views, new RegExp('\\b' + route + ':'));
  assert.match(source('web/js/app.js'), /location\.hash\.slice\(1\)\.split\('\/'\)/);
});

// Windows CI already stages the exact pinned runtime for the installer. Use
// its C API via the Python standard library, without a second Lua download.
const dllRunner = `
from ctypes import CDLL, c_char_p, c_int, c_void_p
from pathlib import Path
import sys

lib = CDLL(str(Path(sys.argv[1]).resolve(strict=True)))
def bind(name, result, *args):
    fn = getattr(lib, name)
    fn.restype, fn.argtypes = result, args
    return fn

state = bind("luaL_newstate", c_void_p)()
if not state:
    sys.exit("Cannot allocate LuaJIT state")
try:
    bind("luaL_openlibs", None, c_void_p)(state)
    load = bind("luaL_loadfile", c_int, c_void_p, c_char_p)
    run = bind("lua_pcall", c_int, c_void_p, c_int, c_int, c_int)
    if load(state, sys.argv[2].encode()) or run(state, 0, 0, 0):
        message = bind("lua_tolstring", c_char_p, c_void_p, c_int, c_void_p)(state, -1, None)
        sys.exit((message or b"LuaJIT error").decode(errors="replace"))
finally:
    bind("lua_close", None, c_void_p)(state)
`;

test('Island LuaJIT handles activity, buttons, private data, retries and unload', t => {
  const staged = process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true'
    && existsSync(new URL('../../' + library, import.meta.url));
  const commands = staged
    ? [['python', '-I', '-c', dllRunner, library, suite]]
    : [['luajit', suite], ['texluajit', suite]];
  for (const [bin, ...args] of commands) {
    const result = spawnSync(bin, args, { cwd: root, windowsHide: true, timeout: 10_000, encoding: 'utf8' });
    if (!staged && result.error?.code === 'ENOENT') continue;
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /island runtime ok/);
    return;
  }
  t.skip('Install luajit or texluajit to run the native plugin harness');
});
