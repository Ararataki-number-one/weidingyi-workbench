-- Exercise the shipped plugin with a fake host. Do not open a browser,
-- contact the local Hub or require a running instance of NodeLane Island.
local root = "http://127.0.0.1:4318/"
local poll, unload, preview, reply, activity, view, opened
local failed, cancelled, stopped = false, false, false
local requests, updates = 0, 0
local alerts, posts, dismissed, postCancels = {}, {}, 0, 0
local url, finished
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
    assert(options.timeout_ms == 1500 and options.proxy == "" and options.follow_redirects == false)
    if options.method == "POST" then
      assert(options.headers["Content-Type"] == "application/json")
      posts[#posts + 1] = { url = options.url, body = options.body, respond = callback }
      return function() postCancels = postCancels + 1 end
    end
    assert(options.method == "GET" and not options.body)
    requests, url = requests + 1, options.url
    if failed then return nil, "failed" end
    reply = callback
    return function() cancelled = true end
  end,
}
package.loaded["island.presentation"] = {
  progress_row = function(spec)
    assert(spec.value >= 0 and spec.value <= 1 and spec.key)
    return spec
  end,
}

local function stack(children) return children end
island = {
  settings = { show_sessions = true, alert_on_finish = true },
  alert = function(spec)
    assert(spec.channel == "alerts" and spec.view.compact and spec.view.expanded)
    alerts[#alerts + 1] = spec
    return { dismiss = function() dismissed = dismissed + 1 end }
  end,
  ui = {
    color = {
      text = { secondary = "gray", tertiary = "muted" }, destructive = "red", positive = "green",
      adaptive = function(seed) assert(seed == "#3D32F5"); return "blue" end,
    },
    pager = function(pages)
      assert(#pages == 2 and pages[1].key == "ai" and pages[2].key == "system")
      return pages
    end,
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
    function activity:finish() finished = true end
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
local feed = root .. "api/widgets/island-feed"
assert(url == feed)
assert(preview({kind = "alert", channel = "alerts"}).view.compact)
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

local function add(fields)
  return idle:sub(1, -2) .. "," .. fields .. "}"
end
deliver(add([["lastEvent":{"id":"old","status":"completed"}]]))
assert(#alerts == 0)
assert(not view.active and contains(view.expanded, "空闲") and contains(view.compact, "AI 0"))
assert(contains(view.compact, "0 B/s") and contains(view.expanded, "1.5 KiB/s"))
local pages = view.expanded.bottom
assert(view.expanded.size == "l" and #pages == 2)
assert(pages[2][1][2].value == 0.252 and pages[2][2][2].value == 1)
local buttons = pages[2][#pages[2]]
assert(#buttons == 4 and opened == nil)
for i, route in ipairs({ "overview", "desktop", "island", "remote" }) do
  buttons[i].click()
  assert(opened == root .. "#" .. route)
end
deliver(idle)
assert(updates == 1, "unchanged summaries should not republish views")

local jobs = add([[
  "activeJob":{"id":"job-1_2"}, "lastEvent":{"id":"new","provider":"codex","status":"completed","title":"done"},
  "tunnel":{"ready":true},"meshcentral":{"ready":true},"gpu":{"percent":5.2e1},
  "sessions":[null,{"provider":"codex","status":"running","title":"\u4F60\u597D\ud83d\ude80\n\"a\"","preview":"PRIVATE"},
    {"provider":"antigravity","status":"idle","title":"second"},{"provider":"codex","title":"third"},
    {"provider":"codex","title":"PRIVATE"}],"extra":[-1.2E-3, false, null, {"ignored":"PRIVATE"}]
]]):gsub('"runningJobs":0', '"runningJobs":1'):gsub('"active":0', '"active":1'):gsub('"codex":0', '"codex":1')
deliver(jobs)
assert(view.active and contains(view.compact, "运行 1") and contains(view.compact, "blue"))
assert(contains(view.expanded, "运行任务 1") and contains(view.expanded, "MeshCentral 就绪"))
assert(contains(view.expanded, "隧道在线") and contains(view.expanded, "GPU"))
assert(contains(view.expanded, '你好🚀 "a"') and contains(view.expanded, "third"))
assert(not contains(activity.state, "PRIVATE") and not contains(view, "PRIVATE"))
assert(#alerts == 1 and contains(alerts[1], "Codex 任务完成") and contains(alerts[1], "done"))
alerts[1].on_click()
assert(opened == root .. "#ai")
deliver(jobs)
assert(#alerts == 1)
local ai = view.expanded.bottom[1]
local actions = ai[#ai]
assert(#actions == 3 and contains(actions[1], "中止任务"))
actions[3].click()
assert(opened == root .. "#ai")
actions[1].click()
actions[2].click()
actions[2].click()
assert(#posts == 2 and posts[1].url == root .. "api/ai/jobs/job-1_2/cancel" and posts[1].body == "{}")
assert(posts[2].url == root .. "api/ai/send-clipboard" and posts[2].body == '{"provider":"codex"}')
posts[1].respond({ status = 200 })
posts[2].respond({ status = 503, body = "PRIVATE" })
assert(not contains(view, "PRIVATE") and contains(view, "核实"))
island.settings.show_sessions = false
island.settings.alert_on_finish = false
local errorJob = jobs:gsub("completed", "failed"):gsub('"new"', '"next"')
deliver(errorJob)
assert(not contains(activity.state, "second") and #alerts == 1)
island.settings.alert_on_finish = true
deliver(errorJob)
assert(#alerts == 1)
deliver((errorJob:gsub('"next"', '"failed"')))
assert(#alerts == 2 and contains(alerts[2], "Codex 任务异常"))
deliver((errorJob:gsub('"next"', '"error"'):gsub("failed", "error")))
assert(#alerts == 3)
deliver((errorJob:gsub('"next"', '"start"'):gsub("failed", "running"):gsub("job%-1_2", "../x")))
assert(#alerts == 3 and not contains(view, "中止任务"))
actions[1].click()
assert(#posts == 2)

deliver("", 404)
assert(url == root .. "api/widgets/overview")
deliver(idle)
assert(contains(view, "AI 0"))
deliver("", 404)
deliver("", 404)
assert(url == root .. "api/island/summary?compact=1")
-- Older Hubs ignore compact=1 and may include escaped, user-authored text.
local legacy = [[{"ai":{"active":3,"codex":1,"antigravity":2,"runningJobs":0,
  "preview":"PRIVATE \"active\":88 \u0000\n"},"clipboard":{"preview":"PRIVATE","count":2},
  "cpu":{"percent":0},"memory":{"percent":22},"network":{"rxBps":1048576,"txBps":1073741824}}]]
local card = deliver(legacy)
assert(view.active and contains(view.compact, "AI 3") and contains(card.expanded, "运行中"))
assert(contains(view.compact, "1.0 MiB/s") and contains(card.expanded, "1.0 GiB/s"))
assert(not contains(view, "PRIVATE") and not contains(card, "PRIVATE") and not contains(activity.state, "PRIVATE"))

for _, bad in ipairs({
  add('"v":' .. string.rep("[", 26) .. "0" .. string.rep("]", 26)),
  add('"v":"' .. string.char(0xed, 0xa0, 0x80) .. '"'),
  add('"v":"' .. string.char(0xf4, 0x90, 0x80, 0x80) .. '"'),
  add([["v":"\ud800"]]), add([["v":"\uDC00"]]), add('"v":[1,]'),
  add([["v":1e999]]), add([["v":01]]), add([["v":1.]]), add([["v":null,"v":false]]),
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
assert(url == feed)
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
deliver(jobs)
local last = view.expanded.bottom[1]
last[#last][1].click()
last[#last][2].click()
poll()
unload()
assert(cancelled and stopped and finished and postCancels == 2 and dismissed == #alerts)
print("island runtime ok")
