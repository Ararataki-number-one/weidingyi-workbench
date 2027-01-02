--[[
==IslandPlugin==
@id weidingyi-island
@name Undef
@version 0.5.5
@api 1
@min_host 0.4.15
@description AI 会话、任务提醒与本机算力
@tags AI 系统
@license GPL-3.0-only
==/IslandPlugin==
==Settings==
[show_sessions]
type = "toggle"
default = true
label = "展开卡显示活跃会话"
[alert_on_finish]
type = "toggle"
default = true
label = "AI 任务完成/异常时弹出灵动岛提醒"
==/Settings==
==Channels==
[default]
kind = "activity"
label = "Undef · AI 指挥岛"
resident = "always"
[alerts]
kind = "alert"
label = "Undef · AI 任务提醒"
==/Channels==
]]

local ffi = require "ffi"
local http = require "island.http"
local presentation = require "island.presentation"
local ui = island.ui
local colors = ui.color
local accent = colors.adaptive("#3D32F5")
local shell = ffi.load("shell32")
ffi.cdef[[
  void * __stdcall ShellExecuteA(void *, const char *, const char *, const char *, const char *, int);
]]

local hub = "http://127.0.0.1:4318/"
local routes = { ai = true, overview = true, desktop = true, island = true, remote = true }
local function open(route, sub)
  if not routes[route] then return end
  local target = hub .. "#" .. route
  if type(sub) == "string" and #sub > 0 and #sub <= 160 and sub:match("^[%w_%-%.:/]+$") then
    target = target .. "/" .. sub
  end
  shell.ShellExecuteA(nil, "open", target, nil, nil, 1)
end

-- LuaJIT has no standard utf8 module. Decode JSON escapes, including surrogate pairs.
local function utf8char(n)
  local function tail(v) return 128 + math.floor(v) % 64 end
  if n < 128 then return string.char(n) end
  if n < 2048 then return string.char(192 + math.floor(n / 64), tail(n)) end
  if n < 65536 then return string.char(224 + math.floor(n / 4096), tail(n / 64), tail(n)) end
  return string.char(240 + math.floor(n / 262144), tail(n / 4096), tail(n / 64), tail(n))
end

-- Reject malformed raw UTF-8 before it can reach the host's text renderer.
local function validate_utf8(body)
  local pos = body:find("[\128-\255]")
  while pos do
    local first, second = body:byte(pos, pos + 1)
    assert(first >= 0xc2 and first <= 0xf4 and second)
    assert(first ~= 0xe0 or second >= 0xa0)
    assert(first ~= 0xed or second < 0xa0)
    assert(first ~= 0xf0 or second >= 0x90)
    assert(first ~= 0xf4 or second < 0x90)
    local size = first < 0xe0 and 2 or first < 0xf0 and 3 or 4
    for i = pos + 1, pos + size - 1 do
      local byte = body:byte(i)
      assert(byte and byte >= 0x80 and byte <= 0xbf)
    end
    pos = body:find("[\128-\255]", pos + size)
  end
end

local null = {} -- Preserve array positions and detect duplicate keys even after null.
local escapes = { ['"'] = '"', ["\\"] = "\\", ["/"] = "/", b = "\b", f = "\f", n = "\n", r = "\r", t = "\t" }
local function decode(body)
  assert(type(body) == "string" and #body <= 65536)
  validate_utf8(body)
  local pos, nodes = 1, 0
  local function peek()
    pos = body:match("^[ \r\n\t]*()", pos)
    return body:sub(pos, pos)
  end
  local function take(c)
    assert(peek() == c)
    pos = pos + 1
  end
  local function hex()
    local n = tonumber(assert(body:match("^%x%x%x%x", pos)), 16)
    pos = pos + 4
    return n
  end
  local function quoted()
    take('"')
    local parts = {}
    while true do
      local stop = assert(body:find('["\\%z\1-\31]', pos))
      parts[#parts + 1] = body:sub(pos, stop - 1)
      pos = stop + 1
      if body:sub(stop, stop) == '"' then return table.concat(parts) end
      assert(body:sub(stop, stop) == "\\")
      local c = body:sub(pos, pos)
      pos = pos + 1
      if c == "u" then
        local n = hex()
        if n >= 0xd800 and n <= 0xdbff then
          assert(body:sub(pos, pos + 1) == "\\u")
          pos = pos + 2
          local low = hex()
          assert(low >= 0xdc00 and low <= 0xdfff)
          n = 65536 + (n - 0xd800) * 1024 + low - 0xdc00
        else
          assert(n < 0xdc00 or n > 0xdfff)
        end
        parts[#parts + 1] = utf8char(n)
      else
        parts[#parts + 1] = assert(escapes[c])
      end
    end
  end
  local function value(depth)
    nodes = nodes + 1
    assert(depth <= 24 and nodes <= 4096)
    local c = peek()
    if c == '"' then return quoted() end
    if c == "{" or c == "[" then
      local close, result = c == "{" and "}" or "]", {}
      pos = pos + 1
      if peek() ~= close then
        repeat
          local key = #result + 1
          if c == "{" then
            key = quoted()
            assert(result[key] == nil)
            take(":")
          end
          result[key] = value(depth + 1)
          if peek() ~= "," then break end
          pos = pos + 1
        until false
      end
      take(close)
      return result
    end
    if body:sub(pos, pos + 3) == "true" then pos = pos + 4; return true end
    if body:sub(pos, pos + 4) == "false" then pos = pos + 5; return false end
    if body:sub(pos, pos + 3) == "null" then pos = pos + 4; return null end
    local start = pos
    assert(not body:match("^%-?0%d", pos))
    pos = assert(body:match("^%-?%d+()", pos))
    if body:sub(pos, pos) == "." then pos = assert(body:match("^%.%d+()", pos)) end
    if body:match("^[Ee]", pos) then pos = assert(body:match("^[Ee][+-]?%d+()", pos)) end
    local n = tonumber(body:sub(start, pos - 1))
    assert(n and math.abs(n) < math.huge)
    return n
  end
  local result = value(1)
  assert(peek() == "")
  return result
end

local units = { "B/s", "KiB/s", "MiB/s", "GiB/s", "TiB/s" }
local function speed(rate)
  assert(rate >= 0 and rate < 1e15)
  local i = 1
  -- Avoid rounding up to 1024 while the next unit would fit.
  while rate >= 1023.5 do rate = rate / 1024; i = i + 1 end
  return string.format((i == 1 or rate >= 100) and "%.0f %s" or "%.1f %s", rate, units[i])
end

local function title(row)
  if type(row.title) ~= "string" or row.title == row.id then return "未命名" end
  local text = row.title:gsub("[%c]", " "):gsub("\194[\128-\159]", " ")
    :gsub("\226\128[\168-\174]", ""):gsub("\226\129[\166-\169]", "")
  local parts = {}
  for char in text:gmatch("[^\128-\191][\128-\191]*") do
    if #parts == 24 then return table.concat(parts) .. "…" end
    parts[#parts + 1] = char
  end
  return text:match("%S") and text or "未命名"
end

local providers = { codex = "Codex", antigravity = "Antigravity" }
local function object(v) return type(v) == "table" and v or null end
local function percent(n) return type(n) == "number" and n >= 0 and n <= 100 end
local function reading(body, feed)
  local data = decode(body)
  local ai, net = data.ai, data.network
  for _, key in ipairs({ "active", "codex", "antigravity", "runningJobs" }) do
    local count = ai[key]
    assert(count >= 0 and count < 1e9 and count % 1 == 0)
  end
  assert(ai.active == ai.codex + ai.antigravity)
  local cpu, ram = data.cpu.percent, data.memory.percent
  assert(percent(cpu) and percent(ram))
  local gpu = object(data.gpu).percent
  local s = {
    busy = ai.active > 0 or ai.runningJobs > 0,
    badge = ai.runningJobs > 0 and "运行 " .. ai.runningJobs or "AI " .. ai.active,
    counts = string.format("Codex %d · Antigravity %d · 运行任务 %d", ai.codex, ai.antigravity, ai.runningJobs),
    cpu = cpu, ram = ram, gpu = percent(gpu) and gpu or nil,
    down = speed(net.rxBps), up = speed(net.txBps),
    tunnel = object(data.tunnel).ready == true,
    mesh = object(data.meshcentral).ready == true,
    sessions = {},
  }
  -- Never copy arbitrary fields from legacy summaries into the activity.
  if not feed then return s end
  local job = object(data.activeJob)
  if ai.runningJobs > 0 and type(job.id) == "string" and #job.id <= 128 and job.id:match("^[%w_%-]+$") then
    s.job = job.id
  end
  if island.settings.show_sessions then
    for _, row in ipairs(object(data.sessions)) do
      if type(row) == "table" and providers[row.provider] then
        local running = row.status == "running" or row.status == "active"
        s.sessions[#s.sessions + 1] = {
          label = providers[row.provider] .. " · " .. title(row), running = running,
        }
        if #s.sessions == 3 then break end
      end
    end
  end
  return s, object(data.lastEvent)
end

local activity, alert, pending, stopped
local posts = {}
local function request(path, body, callback)
  return http.request_async({
    url = hub .. "api/" .. path, proxy = "", follow_redirects = false, timeout_ms = 1500,
    method = body and "POST" or "GET", body = body,
    headers = body and { ["Content-Type"] = "application/json" } or nil,
  }, callback)
end

local function post(key, path, body)
  if stopped or posts[key] then return end
  local function done(reply)
    posts[key] = nil
    if stopped then return end
    local ok = reply and reply.status >= 200 and reply.status < 300
    activity:set { message = ok and "请求已提交" or "请在工作台核实结果" }
  end
  posts[key] = request(path, body, done)
  if not posts[key] then done(nil) end
end

local function button(key, label, click, tint)
  return ui.button(ui.text(label), click, { key = key, accent = tint, frame = { w = "fill" } })
end
local function shortcut(route, label)
  return button("open-" .. route, label, function() open(route) end)
end

local function badge(label, ready)
  return ui.text("● " .. label, { style = "caption", color = ready and colors.positive or colors.text.secondary })
end

local function ai_page(s)
  local actions = { spacing = 4 }
  if s.job then
    actions[1] = button("cancel", "中止任务", function()
      if activity.state.summary.job == s.job then post("cancel", "ai/jobs/" .. s.job .. "/cancel", "{}") end
    end, colors.destructive)
  end
  actions[#actions + 1] = button("clipboard", "剪贴板发 Codex", function()
    post("clipboard", "ai/send-clipboard", '{"provider":"codex"}')
  end, accent)
  actions[#actions + 1] = shortcut("ai", "打开 AI 会话")
  local page = { key = "ai", spacing = 5,
    ui.hstack { spacing = 8, ui.text(s.counts, { style = "caption" }),
      badge(s.tunnel and "隧道在线" or "隧道离线", s.tunnel) },
  }
  if island.settings.show_sessions then
    for _, row in ipairs(s.sessions) do
      page[#page + 1] = badge(row.label, row.running)
    end
  end
  page[#page + 1] = ui.hstack(actions)
  return ui.vstack(page)
end

local function meter(label, n)
  return ui.hstack { spacing = 6, ui.text(label, { style = "caption" }),
    presentation.progress_row { key = label, value = n / 100, color = accent } }
end

local function system_page(s)
  local page = { key = "system", spacing = 4, meter("CPU", s.cpu), meter("RAM", s.ram) }
  if s.gpu then page[#page + 1] = meter("GPU", s.gpu) end
  page[#page + 1] = ui.hstack { spacing = 8,
    ui.text("↓ " .. s.down .. "  ↑ " .. s.up, { style = "caption" }),
    badge(s.tunnel and "隧道在线" or "隧道离线", s.tunnel),
    badge(s.mesh and "MeshCentral 就绪" or "MeshCentral 离线", s.mesh),
  }
  page[#page + 1] = ui.hstack { spacing = 4, shortcut("overview", "总览"), shortcut("desktop", "桌面整理"),
    shortcut("island", "灵动岛"), shortcut("remote", "远程控屏") }
  return ui.vstack(page)
end

local function view(state)
  local s = state.summary
  local tint = s.error and colors.destructive or s.hint and colors.text.tertiary
    or s.busy and accent or colors.positive
  local label = s.hint or (s.busy and "运行中" or "空闲")
  local expanded = { size = "l", center = ui.text("Undef · " .. label, { style = "title" }) }
  if s.hint then
    expanded.bottom = ui.text("请检查本机工作台，正在重试")
  else
    if state.message ~= "" then expanded.trailing = ui.text(state.message, { style = "caption" }) end
    expanded.bottom = ui.pager { key = "pages", open_from = { rate = "system" }, ai_page(s), system_page(s) }
  end
  return {
    active = s.busy == true, minimal = ui.text("U", { color = tint }),
    compact = {
      leading = ui.hstack { spacing = 4, ui.text("●", { color = tint }), ui.text(s.badge or "Undef") },
      trailing = ui.text("· " .. (s.down and "↓" .. s.down or label), { key = "rate", style = "metric" }),
    },
    expanded = expanded,
  }
end

local function alert_view(label, task)
  return {
    compact = { leading = ui.text(label), trailing = ui.text(task, { style = "caption" }) },
    expanded = { size = "m", center = ui.text(label, { style = "title" }), bottom = ui.text(task) },
  }
end

local synced, last_id = false, nil
local function notify(event)
  local id = event.id
  local changed = synced and id ~= last_id
  synced = true
  if not ((type(id) == "string" and #id > 0 and #id <= 256) or type(id) == "number") then return end
  last_id = id
  if not changed or not island.settings.alert_on_finish then return end
  local success = event.status == "completed"
  if not success and event.status ~= "failed" and event.status ~= "error" then return end
  local label = (providers[event.provider] or "AI") .. (success and " 任务完成" or " 任务异常")
  local target_sub = nil
  if providers[event.provider] and type(event.sessionId) == "string" and #event.sessionId > 0
      and #event.sessionId <= 128 and event.sessionId:match("^[%w_%-%.:]+$") then
    target_sub = event.provider .. "/" .. event.sessionId
  end
  if alert then alert:dismiss() end
  alert = island.alert {
    channel = "alerts", duration = 5, accent = success and colors.positive or colors.destructive,
    view = alert_view(label, title(event)), on_click = function() open("ai", target_sub) end,
    on_end = function() alert = nil end,
  }
end

activity = island.activity {
  channel = "default", accent = accent, state = { summary = { hint = "连接中" }, message = "" }, view = view,
}
island.preview(function(request)
  if request.kind == "activity" and request.channel == "default" then
    return { view = view(activity.state), accent = accent }
  elseif request.kind == "alert" and request.channel == "alerts" then
    return { view = alert_view("Codex 任务完成", "示例任务"), accent = accent }
  end
end)

local function unchanged(a, b)
  for k, v in pairs(a) do
    if k ~= "sessions" and b[k] ~= v then return false end
  end
  for k in pairs(b) do if a[k] == nil then return false end end
  if not a.sessions then return true end
  if #a.sessions ~= #b.sessions then return false end
  for i, row in ipairs(a.sessions) do
    if row.label ~= b.sessions[i].label or row.running ~= b.sessions[i].running then return false end
  end
  return true
end
local function publish(s)
  if activity.state.message ~= "" or not unchanged(s, activity.state.summary) then
    activity:set { summary = s, message = "" }
  end
end

local paths = { "widgets/island-feed", "widgets/overview", "island/summary?compact=1" }
local offline, invalid = { hint = "离线" }, { hint = "异常", error = true }
local function fetch(index)
  pending = request(paths[index], nil, function(reply)
    pending = nil
    if stopped then return end
    if not reply then return publish(offline) end
    if reply.status == 404 and paths[index + 1] then return fetch(index + 1) end
    if reply.status ~= 200 then return publish(invalid) end
    local ok, summary, event = pcall(reading, reply.body, index == 1)
    if not ok then return publish(invalid) end
    publish(summary)
    if event then notify(event) end
  end)
  if not pending then publish(offline) end
end
local function poll()
  if not stopped and not pending then fetch(1) end
end

poll()
local timer = island.every(2000, poll)
island.on("unload", function()
  stopped = true
  timer:cancel()
  if pending then pending(); pending = nil end
  for _, cancel in pairs(posts) do cancel() end
  if alert then alert:dismiss(); alert = nil end
  activity:finish()
end)
