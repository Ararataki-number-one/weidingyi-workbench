local loaded = {}
package.preload["island.presentation"] = function()
  return {
    color = { primary = "#ffffff", surface = "#222222" },
    titles = function(a, b) return { a, b } end,
    alert = function(spec) return spec end,
  }
end
package.loaded["ffi"] = nil
package.preload["ffi"] = function() error("no ffi in unit test") end
island = {
  settings = {
    accent = "#3D32F5", battery_color = "#30D158", warning_color = "#FF9F0A", critical_color = "#FF453A",
    show_numbers = true, show_standby = true, refresh_interval = 30, warning = 25, critical = 15,
    notify_low = true, mouse_name = "", keyboard_name = "",
  },
  ui = {
    color = {
      text = { primary = "#fff", secondary = "#aaa" },
      adaptive = function(c) return c end,
    },
    symbol = function(s, o) return { kind = "symbol", s = s, o = o } end,
    text = function(t, o) return { kind = "text", t = t, o = o } end,
    ring = function(v, o) return { kind = "ring", v = v, o = o } end,
    canvas = function(w, h, fn, o) return { kind = "canvas", w = w, h = h } end,
    hstack = function(t) return { kind = "hstack", t = t } end,
    vstack = function(t) return { kind = "vstack", t = t } end,
    zstack = function(t) return { kind = "zstack", t = t } end,
    button = function(c, fn, o) return { kind = "button", o = o } end,
  },
  every = function(ms, fn) assert(ms >= 15000); return { cancel = function() end } end,
  after = function(ms, fn) assert(ms >= 100); return { cancel = function() end } end,
  on = function(ev, fn) loaded[ev] = fn end,
  activity = function(spec) return { set = function() end, finish = function() end } end,
  alert = function(spec) return { dismiss = function() end } end,
}

local mod = assert(dofile("integrations/nodelane-island/weidingyi_peripherals.lua"))

-- 1. Live-captured HECATE G5M Pro reply: 04 00 00 1A 00 00 00 00 62 00 ... => 98%, discharging
local g5m = { [0]=0x04, 0x00, 0x00, 0x1A, 0x00, 0x00, 0x00, 0x00, 0x62, 0x00 }
local r1 = assert(mod.parse_hecate_nordic_reply(g5m, 64))
assert(r1.battery == 98 and r1.charging == false)

-- Charging state code=2
g5m[8] = 64; g5m[9] = 2
local r1c = assert(mod.parse_hecate_nordic_reply(g5m, 64))
assert(r1c.battery == 64 and r1c.charging == true)

-- 2. HECATE Compx 35BB:D3FB mouse reply
local hc = { [0]=0x08, 0x04, 0x00, 0x00, 0x00, 0x01, 77, 1, 0,0,0,0,0,0,0,0, 0 }
local r2 = assert(mod.parse_hecate_compx_reply(hc, 17))
assert(r2.battery == 77 and r2.charging == true)

-- 3. MCHOSE K99 V2 41E4:2001 session signature + battery reply + async push
local sig = { [0]=0x13, 0x05, 0x01, 0x00, 0x0A, 3, 0, 0, 0, 1, 223, 0,0,0,0,0,0,0,0, 0 }
local sum = 0; for i = 0, 18 do sum = sum + sig[i] end; sig[19] = sum % 256
local r3s = assert(mod.parse_mchose_compx_reply(sig, 20))
assert(r3s.ack == true and r3s.model == "MCHOSE K99 V2")

local kb = { [0]=0x13, 0x4A, 0x01, 0x00, 0x02, 85, 0x10, 0,0,0,0,0,0,0,0,0,0,0,0, 0 }
sum = 0; for i = 0, 18 do sum = sum + kb[i] end; kb[19] = sum % 256
local r3b = assert(mod.parse_mchose_compx_reply(kb, 20))
assert(r3b.battery == 85 and r3b.charging == true)

local push = { [0]=0x13, 0x0A, 0x01, 0x00, 0x04, 0x05, 94, 0x00, 0,0,0,0,0,0,0,0,0,0,0, 0 }
sum = 0; for i = 0, 18 do sum = sum + push[i] end; push[19] = sum % 256
local r3p = assert(mod.parse_mchose_compx_reply(push, 20))
assert(r3p.battery == 94 and r3p.charging == false)

-- 4. Frame checksum helper
local f = mod.compx_kb_frame(0x4A, 0x01)
assert(f[0] == 0x13 and f[1] == 0x4A and f[2] == 0x01 and f[19] == 0x5E)

-- 5. Grace cache + BLE/2.4G deduplication
local list = mod.process_scan({
  { id = "hid:35BB:D00B", kind = "mouse", name = "HECATE G5M Pro", via = "2.4G 无线", battery = 98, charging = false, online = true },
  { id = "hid:41E4:2001", kind = "keyboard", name = "MCHOSE 无线键盘", via = "2.4G 无线", battery = nil, charging = false, online = false },
  { id = "ble:k99", kind = "keyboard", name = "K99 V2 5.0", via = "蓝牙 5.0", battery = 90, charging = false, online = true },
}, 1000)
assert(#list == 2 and list[1].id == "hid:35BB:D00B" and list[2].id == "ble:k99")

-- Mouse sleeps within grace window -> preserves 98%
local list2 = mod.process_scan({
  { id = "hid:35BB:D00B", kind = "mouse", name = "HECATE G5M Pro", via = "2.4G 无线", battery = nil, charging = false, online = false },
}, 1200)
assert(#list2 == 1 and list2[1].battery == 98 and list2[1].online == false)

print("peripherals runtime ok")
