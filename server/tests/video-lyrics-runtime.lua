-- Exercise weidingyi_video_lyrics.lua under a mock Island host.
local hub = "http://127.0.0.1:4318/api/media/video-lyrics"
local poll_cb, poll_ms, reply_cb, unload_cb, preview_cb, act_view
local finished, stopped = false, false
local posts = {}

package.loaded["island.http"] = {
  request_async = function(options, callback)
    if options.method == "POST" then
      posts[#posts + 1] = { url = options.url, body = options.body, cb = callback }
      return function() end
    end
    assert(options.url == hub and options.method == "GET")
    reply_cb = callback
    return function() end
  end,
}

-- Minimal JSON decoder for the test harness
local function decode_simple(str)
  -- Use Lua pattern-safe table constructor only on trusted test payloads
  local map = {
    idle = { active = false, mode = "idle" },
    listening = { active = true, mode = "listening", liveCaptionsRunning = false },
    lyrics = {
      active = true, mode = "lyrics", playing = true, offsetDeltaSec = 0.5,
      track = { title = "起风了", artist = "买辣椒也用券" },
      currentLine = "我曾难自拔于世界之大",
      window = {
        { index = 1, text = "这一路上走走停停", active = false },
        { index = 2, text = "我曾难自拔于世界之大", translation = "Once lost in this vast world", active = true },
        { index = 3, text = "也沉溺于其中梦话", active = false },
      },
      liveCaptionsRunning = false,
    },
    captions = {
      active = true, mode = "captions", playing = true,
      caption = "大家好欢迎来到本期视频",
      liveCaptionsRunning = true,
    },
  }
  return assert(map[str], "unexpected fixture: " .. tostring(str))
end

package.loaded["island.json"] = { decode = decode_simple }

local function stack(c) return c end
island = {
  settings = { accent = "#FF6B9D", auto_recognize = true, compact_lyrics = true, show_translation = true },
  ui = {
    color = {
      text = { secondary = "gray", tertiary = "muted" },
      adaptive = function(hex) return hex end,
    },
    text = function(v, o) return { text = v, options = o } end,
    hstack = stack, vstack = stack,
    button = function(child, click, o) return { child, click = click, options = o } end,
  },
  activity = function(spec)
    assert(spec.channel == "lyrics" and spec.priority == 76)
    local obj = { state = spec.state }
    function obj:set(patch)
      for k, v in pairs(patch) do self.state[k] = v end
      act_view = spec.view(self.state)
    end
    function obj:finish() finished = true end
    act_view = spec.view(obj.state)
    return obj
  end,
  preview = function(fn) preview_cb = fn end,
  every = function(ms, fn)
    poll_ms, poll_cb = ms, fn
    return { cancel = function() stopped = true end }
  end,
  on = function(ev, fn)
    if ev == "unload" then unload_cb = fn end
  end,
}

local function contains(node, needle)
  if type(node) == "string" then return node:find(needle, 1, true) ~= nil end
  if type(node) == "table" then
    for _, v in pairs(node) do if contains(v, needle) then return true end end
  end
  return false
end

dofile("integrations/nodelane-island/weidingyi_video_lyrics.lua")
assert(preview_cb({ kind = "activity", channel = "lyrics" }).view.compact)

-- Deliver lyrics payload
assert(reply_cb)
reply_cb({ status = 200, body = "lyrics" })
assert(poll_ms == 750)
assert(act_view.active == true)
assert(contains(act_view.compact, "我曾难自拔于世界之大"))
assert(contains(act_view.expanded, "起风了"))
assert(contains(act_view.expanded, "Once lost in this vast world"))
assert(contains(act_view.expanded, "+0.5s"))

-- Trigger buttons inside expanded bottom vstack
local rows = act_view.expanded.bottom
local actions = rows[#rows]
assert(#actions == 4)
actions[1].click() -- 重新识曲
actions[2].click() -- -0.5s
actions[4].click() -- 实时字幕
assert(#posts >= 4) -- initial auto sync + 3 button clicks

-- Switch to Live Captions fallback
poll_cb()
reply_cb({ status = 200, body = "captions" })
assert(contains(act_view.compact, "CC") and contains(act_view.compact, "大家好欢迎来到本期视频"))
assert(contains(act_view.expanded, "关闭字幕"))

-- Switch to idle -> finishes activity cleanly
poll_cb()
reply_cb({ status = 200, body = "idle" })
assert(finished == true and poll_ms == 2200)

unload_cb()
assert(stopped == true)
print("video-lyrics runtime ok")
