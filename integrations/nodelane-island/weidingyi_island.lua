--[[
==IslandPlugin==
@id weidingyi-island
@name Undef
@version 0.4.2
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

local hub = "http://127.0.0.1:4318/"
local accent = "#3D32F5"
local function shortcut(route, label)
  return ui.button(ui.text(label), function()
    shell.ShellExecuteA(nil, "open", hub .. "#" .. route, nil, nil, 1)
  end, { key = "open-" .. route, frame = { w = "fill" } })
end

local muted, blue, green, red = "#98A2B3", "#729CFF", "#32D583", "#FF7676"
local connecting = { label = "连接中", color = muted, hint = "正在连接本机工作台…" }
local offline = { label = "离线", color = muted, hint = "请在本机启动 Undef，连接将自动恢复" }
local invalid = { label = "异常", color = red, hint = "工作台摘要不可用，正在重试" }

local function meter(name, percent)
  return ui.hstack {
    spacing = 6, frame = { w = "fill" },
    ui.text(string.format("%s %.0f%%", name, percent), { key = name, style = "caption" }),
    ui.progress(percent / 100, { key = name .. "-bar", color = blue, frame = { w = "fill" } }),
  }
end

local function view(state)
  local s = state.summary
  local dot = ui.text("●", { key = "status", color = s.color, style = "caption" })
  local header = ui.hstack { spacing = 6, dot, ui.text("Undef · " .. s.label, { style = "title" }) }
  local expanded
  if s.hint then
    expanded = { size = "m", center = header, bottom = ui.text(s.hint) }
  else
    expanded = {
      size = "l",
      center = ui.vstack {
        spacing = 4,
        header,
        ui.text(s.sessions, { style = "subtitle" }),
      },
      bottom = ui.vstack {
        spacing = 8,
        ui.text("↓ " .. s.down .. "    ↑ " .. s.up, { key = "network", style = "metric" }),
        ui.hstack { spacing = 14, meter("CPU", s.cpu), meter("RAM", s.ram) },
        ui.hstack {
          spacing = 6,
          shortcut("overview", "总览"), shortcut("ai", "AI 会话"),
          shortcut("remote", "远程控屏"), shortcut("settings", "设置"),
        },
      },
    }
  end
  return {
    active = s.busy == true,
    minimal = ui.text("U", { style = "metric", color = s.color }),
    compact = {
      leading = ui.hstack { spacing = 5, dot, ui.text(s.badge or "Undef") },
      trailing = ui.text(s.down and "↓ " .. s.down or s.label, { key = "rate", style = "metric" }),
    },
    expanded = expanded,
  }
end

local activity = island.activity {
  channel = "default", accent = accent, state = { summary = connecting }, view = view,
}
island.preview(function(request)
  if request.kind == "activity" and request.channel == "default" then
    return { view = view(activity.state), accent = accent }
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

local units = { "B/s", "KiB/s", "MiB/s", "GiB/s", "TiB/s" }
local function speed(rate)
  assert(rate >= 0 and rate < 1e15)
  local i = 1
  -- Avoid rounding up to 1024 while the next unit would fit.
  while rate >= 1023.5 do rate = rate / 1024; i = i + 1 end
  return string.format((i == 1 or rate >= 100) and "%.0f %s" or "%.1f %s", rate, units[i])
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
  local busy = ai.active > 0 or ai.runningJobs > 0
  return {
    label = busy and "运行中" or "空闲", busy = busy, color = busy and blue or green,
    badge = ai.active == 0 and busy and "任务 " .. ai.runningJobs or "AI " .. ai.active,
    down = down, up = up, cpu = cpu, ram = ram,
    sessions = string.format("Codex %d   ·   Antigravity %d   ·   运行任务 %d",
      ai.codex, ai.antigravity, ai.runningJobs),
  }
end

-- Island shallow-merges updates. Replace the whole reading when the Hub
-- disconnects so a stale load or task count cannot survive in the preview.
local function publish(summary)
  local previous = activity.state.summary
  if summary == previous then return end
  if summary.badge and summary.badge == previous.badge and summary.sessions == previous.sessions
    and summary.down == previous.down and summary.up == previous.up
    and summary.cpu == previous.cpu and summary.ram == previous.ram then return end
  activity:set { summary = summary }
end

local pending
local function poll()
  if pending then return end
  pending = http.request_async({
    url = hub .. "api/island/summary?compact=1",
    proxy = "", follow_redirects = false, timeout_ms = 1500,
  }, function(reply)
    pending = nil
    if not reply then return publish(offline) end
    if reply.status == 200 and type(reply.body) == "string" and #reply.body <= 65536 then
      local ok, state = pcall(reading, reply.body)
      if ok then return publish(state) end
    end
    publish(invalid)
  end)
  if not pending then publish(offline) end
end

poll()
local timer = island.every(2000, poll)
island.on("unload", function()
  timer:cancel()
  if pending then pending(); pending = nil end
end)
