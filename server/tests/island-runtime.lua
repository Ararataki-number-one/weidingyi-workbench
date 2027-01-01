-- Exercise the shipped plugin with a fake host. Do not open a browser,
-- contact the local Hub or require a running instance of NodeLane Island.
local root = "http://127.0.0.1:4318/"
local poll, unload, preview, reply, activity, view, opened
local failed, cancelled, stopped = false, false, false
local requests, updates = 0, 0
package.loaded.ffi = {
  cdef = function() end,
  load = function(name)
    assert(name == "shell32")
    return { ShellExecuteA = function(_, verb, url, args, cwd, show)
      assert(verb == "open" and args == nil and cwd == nil and show == 1)
      opened = url
    end }
  end,
}
package.loaded["island.http"] = {
  request_async = function(options, callback)
    assert(options.url == root .. "api/island/summary?compact=1")
    assert(options.timeout_ms == 1500 and options.proxy == "" and options.follow_redirects == false)
    requests = requests + 1
    if failed then return nil, "failed" end
    reply = callback
    return function() cancelled = true end
  end,
}

local function stack(children) return children end
island = {
  ui = {
    text = function(value, options) return { text = value, options = options } end,
    hstack = stack, vstack = stack,
    button = function(child, click, options)
      return { child, click = click, options = options }
    end,
    progress = function(value, options)
      assert(value >= 0 and value <= 1)
      return { value = value, options = options }
    end,
  },
  activity = function(spec)
    assert(spec.channel == "default")
    activity = { state = spec.state }
    function activity:set(patch)
      for k, v in pairs(patch) do self.state[k] = v end
      view = spec.view(self.state)
      updates = updates + 1
    end
    view = spec.view(activity.state)
    return activity
  end,
  preview = function(fn) preview = fn end,
  every = function(ms, fn)
    assert(ms == 2000)
    poll = fn
    return { cancel = function() stopped = true end }
  end,
  on = function(event, fn) assert(event == "unload"); unload = fn end,
}

local function contains(node, text)
  if type(node) == "string" then return node:find(text, 1, true) ~= nil end
  if type(node) == "table" then
    for _, item in pairs(node) do if contains(item, text) then return true end end
  end
  return false
end

dofile("integrations/nodelane-island/weidingyi_island.lua")
assert(not view.active and contains(view.compact, "连接中"))
assert(not preview({ kind = "alert", channel = "default" }))
poll()
assert(requests == 1, "overlapping requests")
local idle = [[{"ai":{"active":0,"codex":0,"antigravity":0,"runningJobs":0},
  "cpu":{"percent":25.2},"memory":{"percent":100},"network":{"rxBps":0,"txBps":1536}}]]
local function deliver(body, status)
  if not reply then poll() end
  local callback = assert(reply)
  reply = nil
  callback(body and { status = status or 200, body = body } or nil)
  return preview({ kind = "activity", channel = "default" }).view
end

deliver(idle)
assert(not view.active and contains(view.expanded, "空闲") and contains(view.compact, "AI 0"))
assert(contains(view.compact, "0 B/s") and contains(view.expanded, "1.5 KiB/s"))
local meters = view.expanded.bottom[2]
assert(meters[1][2].value == 0.252 and meters[2][2].value == 1)
local buttons = view.expanded.bottom[3]
assert(#buttons == 4 and opened == nil)
for i, route in ipairs({ "overview", "ai", "remote", "settings" }) do
  buttons[i].click()
  assert(opened == root .. "#" .. route)
end
deliver(idle)
assert(updates == 1, "unchanged summaries should not republish views")

local jobs = idle:gsub('"runningJobs":0', '"runningJobs":1')
deliver(jobs)
assert(view.active and contains(view.compact, "任务 1") and contains(view.expanded, "运行任务 1"))
-- Older Hubs ignore compact=1 and may include escaped, user-authored text.
local legacy = [[{"ai":{"active":3,"codex":1,"antigravity":2,"runningJobs":0,
  "preview":"PRIVATE \"active\":88 \u0000\n"},"clipboard":{"preview":"PRIVATE","count":2},
  "cpu":{"percent":0},"memory":{"percent":22},"network":{"rxBps":1048576,"txBps":1073741824}}]]
local card = deliver(legacy)
assert(view.active and contains(view.compact, "AI 3") and contains(card.expanded, "运行中"))
assert(contains(view.compact, "1.0 MiB/s") and contains(card.expanded, "1.0 GiB/s"))
assert(not contains(view, "PRIVATE") and not contains(card, "PRIVATE") and not contains(activity.state, "PRIVATE"))

for _, bad in ipairs({
  "{}", idle .. "false", string.rep(" ", 65537) .. idle,
  idle:gsub('"codex":0', '"codex":1'),
  idle:gsub('"active":0', '"active":0,"active":0'),
  idle:gsub('"runningJobs":0', '"runningJobs":0.2'),
  idle:gsub('"percent":100', '"percent":101'),
  (idle:gsub('"rxBps":0', '"rxBps":-1')),
}) do
  card = deliver(bad)
  assert(not view.active and contains(view.compact, "异常") and not contains(card, "CPU"))
  assert(not activity.state.summary.sessions)
end
deliver(idle, 503)
assert(contains(view.compact, "异常"))
deliver(nil)
assert(contains(view.compact, "离线"))
deliver(legacy)
assert(view.active)
failed = true
poll()
assert(not view.active and contains(view.compact, "离线"))
failed = false
poll()
unload()
assert(cancelled and stopped)
print("island runtime ok")
