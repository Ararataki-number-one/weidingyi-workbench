import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const pluginPath = new URL('../../integrations/nodelane-island/weidingyi_peripherals.lua', import.meta.url);
const plugin = readFileSync(pluginPath, 'utf8');
const suite = 'server/tests/peripherals-runtime.lua';
const library = 'desktop/src-tauri/engines/island/lua51.dll';

test('Peripherals Island plugin declares valid v1 headers, settings, and channels', () => {
  assert.match(plugin, /^@id\s+undef-peripherals\r?$/m);
  assert.match(plugin, /^@api\s+1\r?$/m);
  assert.match(plugin, /^@version\s+0\.5\.4\r?$/m);
  assert.match(plugin, /^@min_host\s+0\.4\.15\r?$/m);
  for (const key of ['accent', 'show_numbers', 'show_standby', 'refresh_interval', 'warning', 'critical', 'notify_low', 'mouse_name', 'keyboard_name']) {
    assert.ok(plugin.includes('[' + key + ']'), `Missing setting [${key}]`);
  }
  assert.match(plugin, /\[battery\][\s\S]*kind\s*=\s*"activity"[\s\S]*resident\s*=\s*"always"/);
  assert.match(plugin, /\[battery_low\][\s\S]*kind\s*=\s*"alert"/);
  assert.doesNotMatch(plugin, /\b(?:loadstring|dofile|loadfile)\s*\(/);
  assert.ok(plugin.includes('0x35BB') && plugin.includes('0x41E4'), 'Includes HECATE and MCHOSE vendor IDs');
});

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

test('Peripherals LuaJIT parses HECATE G5M Pro, Compx, and MCHOSE K99 V2 frames cleanly', t => {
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
    assert.match(result.stdout, /peripherals runtime ok/);
    return;
  }
  t.skip('Install luajit or texluajit to run the peripherals LuaJIT harness');
});
