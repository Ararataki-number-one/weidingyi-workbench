--[[
==IslandPlugin==
@id weidingyi-island
@name Undef
@version 0.4.0
@api 1
@min_host 0.4.2
@description 查看 Codex 与 Antigravity 活跃会话、运行任务、网速与系统负载
@tags AI 系统
@license GPL-3.0-only
==/IslandPlugin==
==Channels==
[default]
kind = "activity"
label = "Undef · AI 工作台"
resident = "always"
==/Channels==
]]

local ffi = require "ffi"
local http = require "island.http"
local ui = island.ui
local shell = ffi.load("shell32")
ffi.cdef[[
  void * __stdcall ShellExecuteA(void *, const char *, const char *, const char *, const char *, int);
]]

local function open_workbench()
  shell.ShellExecuteA(nil, "open", "http://127.0.0.1:4318/", nil, nil, 1)
end

local offline = {
  online = false, badge = "Undef · 离线", sessions = "工作台未连接",
  jobs = "任务 —", network = "请在本机启动 Undef", load = "CPU —   RAM —",
}

local function view(state)
  local green = "#32D583"
  local dot = state.online and green or "#98A2B3"
  return {
    compact = {
      leading = ui.text("●", { color = dot, style = "caption" }),
      trailing = ui.text(state.badge, { key = "badge", style = "metric" }),
    },
    expanded = {
      size = "l",
      center = ui.text(state.sessions, { style = "subtitle" }),
      bottom = ui.vstack {
        spacing = 6,
        ui.text(state.jobs, { color = dot }),
        ui.text(state.network, { style = "metric" }),
        ui.text(state.load, { style = "caption" }),
        ui.button(ui.text("打开 Undef 工作台"), open_workbench),
      },
    },
  }
end

local activity = island.activity { channel = "default", state = offline, view = view }
island.preview(function(request)
  if request.kind == "activity" and request.channel == "default" then
    return { view = view(activity.state) }
  end
end)

-- The summary is a two-level object. Consume quoted strings as single tokens
-- so clipboard and conversation previews can never supply keys or readings.
local function parse_summary(body)
  local pos = 1
  local function peek()
    pos = body:match("^[ \r\n\t]*()", pos)
    return body:sub(pos, pos)
  end
  local function take(char)
    assert(peek() == char)
    pos = pos + 1
  end
  local function quoted()
    take('"')
    local start = pos
    while true do
      pos = assert(body:find('["\\%c]', pos))
      local char = body:sub(pos, pos)
      pos = pos + 1
      if char == '"' then return body:sub(start, pos - 2) end
      assert(char == "\\")
      if body:sub(pos, pos) == "u" then
        assert(body:match("^u%x%x%x%x", pos))
        pos = pos + 5
      else
        assert(body:match('^["\\/bfnrt]', pos))
        pos = pos + 1
      end
    end
  end
  local function scalar()
    if peek() == '"' then quoted(); return false end
    if body:sub(pos, pos + 3) == "null" then pos = pos + 4; return false end
    local token = assert(body:match("^%d+%.?%d*", pos))
    assert(not token:match("^0%d") and not token:match("%.$"))
    pos = pos + #token
    return tonumber(token)
  end
  local function object(root)
    take("{")
    local fields = {}
    if peek() ~= "}" then
      repeat
        local key = quoted()
        assert(fields[key] == nil)
        take(":")
        fields[key] = root and object(false) or scalar()
        if peek() ~= "," then break end
        take(",")
      until false
    end
    take("}")
    return fields
  end
  local data = object(true)
  assert(peek() == "")
  return data
end

local function speed(rate)
  assert(rate >= 0 and rate < 1e15)
  if rate >= 1048576 then return string.format("%.1f MB/s", rate / 1048576) end
  return string.format("%.1f KB/s", rate / 1024)
end

local function reading(body)
  local data = parse_summary(body)
  local ai, net = data.ai, data.network
  for _, key in ipairs({ "active", "codex", "antigravity", "runningJobs" }) do
    local count = ai[key]
    assert(count >= 0 and count < 1e9 and count % 1 == 0)
  end
  assert(ai.active == ai.codex + ai.antigravity)
  local cpu, ram = data.cpu.percent, data.memory.percent
  assert(cpu >= 0 and cpu <= 100 and ram >= 0 and ram <= 100)
  local down, up = speed(net.rxBps), speed(net.txBps)
  return {
    online = true, badge = "AI " .. ai.active .. " · ↓" .. down,
    sessions = string.format("Codex %d   ·   Antigravity %d", ai.codex, ai.antigravity),
    jobs = string.format("活跃会话 %d   ·   运行中任务 %d", ai.active, ai.runningJobs),
    network = "↓ " .. down .. "    ↑ " .. up,
    load = string.format("CPU %.0f%%    RAM %.0f%%", cpu, ram),
  }
end

local pending
local function poll()
  if pending then return end
  pending = http.request_async({
    url = "http://127.0.0.1:4318/api/island/summary",
    proxy = "", follow_redirects = false, timeout_ms = 1500,
  }, function(reply)
    pending = nil
    if reply and reply.status == 200 and type(reply.body) == "string" and #reply.body <= 65536 then
      local ok, state = pcall(reading, reply.body)
      if ok then return activity:set(state) end
    end
    activity:set(offline)
  end)
  if not pending then activity:set(offline) end
end

poll()
local timer = island.every(2000, poll)
island.on("unload", function()
  timer:cancel()
  if pending then pending(); pending = nil end
end)
