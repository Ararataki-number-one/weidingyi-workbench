--[[
==IslandPlugin==
@id weidingyi-island
@name Undef
@version 1.0.0
@api 1
@min_host 0.4.2
@description 本地 Codex / Antigravity 任务、实时网速与硬件负载
@tags AI 系统
==/IslandPlugin==
==Channels==
[default]
kind = "activity"
label = "Undef · 个人工作台"
resident = "always"
==/Channels==
]]

local http = require "island.http"
local ffi = require "ffi"
local ui = island.ui
local hub = "http://127.0.0.1:4318/"
local shell = ffi.load("shell32")
ffi.cdef[[
  void * __stdcall ShellExecuteA(void *, const char *, const char *, const char *, const char *, int);
]]

-- Only this fixed address is passed to the Windows URL handler.
local function open_hub()
  shell.ShellExecuteA(nil, "open", hub, nil, nil, 1)
end

local function view(state)
  return {
    compact = { trailing = ui.text(state.badge, { key = "badge" }) },
    expanded = {
      size = "l",
      center = ui.text(state.jobs),
      bottom = ui.vstack {
        spacing = 5,
        ui.text(state.net),
        ui.text(state.load),
        ui.button(ui.text("Open Workbench"), open_hub),
      },
    },
  }
end

local offline = { badge = "SymHub", jobs = "Hub offline", net = "Start SymHub on this PC", load = " " }
local activity = island.activity { state = offline, view = view }
island.preview(function(request)
  if request.kind == "activity" and request.channel == "default" then
    return { view = view(activity.state) }
  end
end)

local function speed(rate)
  if rate >= 1048576 then return string.format("%.1f MB/s", rate / 1048576) end
  return string.format("%.1f KB/s", rate / 1024)
end

-- Extract only numeric fields from the Hub's small flat summary objects.
-- Remove escaped characters and free text first so arbitrary previews cannot
-- introduce braces or fake keys. No evaluation or rendering of response text.
local function reading(body)
  if not body or #body > 65536 then return offline end
  local data = body:gsub("\\.", "_"):gsub('"[^"]*"', function(value)
    if value:match('^"%w+"$') then return value end
    return '""'
  end)
  local function field(group, key)
    local object = data:match('"' .. group .. '"%s*:%s*{([^{}]*)}')
    return tonumber(object and object:match('"' .. key .. '"%s*:%s*([%d%.eE%+%-]+)'))
  end
  local active, jobs = field("ai", "active"), field("ai", "runningJobs")
  local rx, tx = field("network", "rxBps"), field("network", "txBps")
  local cpu, ram = field("cpu", "percent"), field("memory", "percent")
  if not (active and jobs and rx and tx and cpu and ram) then return offline end
  return {
    badge = "AI " .. active .. "  ↓" .. speed(rx),
    jobs = string.format("AI %d  ·  Jobs %d", active, jobs),
    net = "↓ " .. speed(rx) .. "   ↑ " .. speed(tx),
    load = string.format("CPU %.0f%%   RAM %.0f%%", cpu, ram),
  }
end

local pending
local function poll()
  if pending then return end
  pending = http.request_async({
    url = hub .. "api/island/summary",
    proxy = "", follow_redirects = false, timeout_ms = 1500,
  }, function(reply)
    pending = nil
    activity:set(reading(reply and reply.status == 200 and reply.body))
  end)
  if not pending then activity:set(offline) end
end

poll()
local timer = island.every(2000, poll)
island.on("unload", function()
  timer:cancel()
  if pending then pending() end
end)
