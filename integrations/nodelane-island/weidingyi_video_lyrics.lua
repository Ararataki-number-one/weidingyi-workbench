--[[
==IslandPlugin==
@id          undef-video-lyrics
@name        视频歌词
@description 配合浏览器扩展或系统内录，刷抖音/B站/YouTube秒出官方歌词，支持演唱会拼音锁句与原片字幕
@version     0.5.6
@author      Undef
@api         1
@min_host    0.4.15
@tags        视频 歌词 识曲 字幕
@license     GPL-3.0-only
==/IslandPlugin==

==Settings==
[accent]
type = "color"
label = "歌词强调色"
default = "#FF6B9D"

[auto_recognize]
type = "toggle"
label = "播放视频时自动听歌识曲"
default = true

[compact_lyrics]
type = "toggle"
label = "收起胶囊时滚动当前歌词"
default = true

[show_translation]
type = "toggle"
label = "展开卡显示歌词翻译（如有）"
default = false
==/Settings==

==Channels==
[lyrics]
kind = "activity"
label = "Undef · 视频歌词"
description = "显示视频听歌识曲后的同步歌词，或 Windows 11 实时字幕。"
resident = "on_demand"
==/Channels==
]]

local http = require "island.http"
local ui = island.ui
local C = ui.color

-- Self-contained UTF-8 JSON decoder (NodeLane Island host does not ship a built-in island.json)
local function utf8char(n)
    local function tail(v) return 128 + math.floor(v) % 64 end
    if n < 128 then return string.char(n) end
    if n < 2048 then return string.char(192 + math.floor(n / 64), tail(n)) end
    if n < 65536 then return string.char(224 + math.floor(n / 4096), tail(n / 64), tail(n)) end
    return string.char(240 + math.floor(n / 262144), tail(n / 4096), tail(n / 64), tail(n))
end

local json_escapes = { ['"'] = '"', ["\\"] = "\\", ["/"] = "/", b = "\b", f = "\f", n = "\n", r = "\r", t = "\t" }
local function json_decode(body)
    assert(type(body) == "string" and #body <= 131072)
    local pos, nodes = 1, 0
    local function peek()
        pos = body:match("^[ \r\n\t]*()", pos)
        return body:sub(pos, pos)
    end
    local function take(c) assert(peek() == c); pos = pos + 1 end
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
            local c = body:sub(pos, pos); pos = pos + 1
            if c == "u" then
                local n = hex()
                if n >= 0xd800 and n <= 0xdbff and body:sub(pos, pos + 1) == "\\u" then
                    pos = pos + 2
                    local low = hex()
                    n = 65536 + (n - 0xd800) * 1024 + low - 0xdc00
                end
                parts[#parts + 1] = utf8char(n)
            else
                parts[#parts + 1] = assert(json_escapes[c])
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
                    if c == "{" then key = quoted(); take(":") end
                    local v = value(depth + 1)
                    if v ~= nil then result[key] = v end
                    if peek() ~= "," then break end
                    pos = pos + 1
                until false
            end
            take(close)
            return result
        end
        if body:sub(pos, pos + 3) == "true" then pos = pos + 4; return true end
        if body:sub(pos, pos + 4) == "false" then pos = pos + 5; return false end
        if body:sub(pos, pos + 3) == "null" then pos = pos + 4; return nil end
        local start = pos
        pos = assert(body:match("^%-?%d+()", pos))
        if body:sub(pos, pos) == "." then pos = assert(body:match("^%.%d+()", pos)) end
        if body:match("^[Ee]", pos) then pos = assert(body:match("^[Ee][+-]?%d+()", pos)) end
        return assert(tonumber(body:sub(start, pos - 1)))
    end
    return value(1)
end

local hub = "http://127.0.0.1:4318/api/media/video-lyrics"
local cfg = island.settings
local activity_id = "video-lyrics"
local act, pending, timer, stopped
local current_ms = 2200
local last_auto_synced = nil
local posts = {}

local function clean_line(text)
    if type(text) ~= "string" then return "" end
    return (text:gsub("[\r\n\t]+", " "):gsub("^%s+", ""):gsub("%s+$", ""))
end

local function truncate_utf8(text, max_chars)
    text = clean_line(text)
    local out = {}
    for ch in text:gmatch("[^\128-\191][\128-\191]*") do
        if #out == max_chars then return table.concat(out) .. "…" end
        out[#out + 1] = ch
    end
    return text
end

local function post(key, subpath, body, on_done)
    if stopped or posts[key] then return end
    local function done(reply)
        posts[key] = nil
        if stopped then return end
        if on_done then on_done(reply) end
    end
    posts[key] = http.request_async({
        url = hub .. subpath,
        method = "POST",
        proxy = "",
        follow_redirects = false,
        timeout_ms = 12000,
        headers = { ["Content-Type"] = "application/json" },
        body = body,
    }, done)
    if not posts[key] then done(nil) end
end

local function trigger_recognize()
    if act then act:set { hint = "正在识曲…" } end
    post("recognize", "/recognize", "{}", function()
        if act then act:set { hint = "" } end
    end)
end

local function nudge(delta)
    post("nudge", "/config", string.format('{"nudgeSec":%.1f}', delta), function()
        if act then act:set { hint = string.format("已微调 %+.1fs", delta) } end
    end)
end

local function toggle_captions(running)
    local action = running and "stop" or "start"
    post("captions", "/captions", '{"action":"' .. action .. '"}', function()
        if act then act:set { hint = running and "已关闭实时字幕" or "已开启实时字幕" } end
    end)
end

local function overlay_cmd(action, position, hint_text)
    local body = position
        and string.format('{"action":"%s","position":"%s"}', action, position)
        or string.format('{"action":"%s"}', action)
    post("overlay-" .. action, "/overlay", body, function()
        if act and hint_text then act:set { hint = hint_text } end
    end)
end

local function sync_auto_setting()
    local want = cfg.auto_recognize ~= false
    if last_auto_synced == want then return end
    last_auto_synced = want
    post("auto", "/config", want and '{"autoRecognize":true}' or '{"autoRecognize":false}')
end

local function action_btn(key, label, click, tint)
    return ui.button(ui.text(label), click, { key = key, accent = tint, frame = { w = "fill" } })
end

local function build_view(s)
    local accent = C.adaptive(cfg.accent or "#FF6B9D")
    local mode = s.mode or "idle"
    local track = type(s.track) == "table" and s.track or nil
    local title = track and clean_line(track.title) or ""
    local artist = track and clean_line(track.artist) or ""
    local line = clean_line(s.currentLine)
    local caption = clean_line(s.caption)

    local overlay_on = s.desktopOverlay == true
    local compact_text
    if overlay_on then
        -- When the BetterLyrics-style floating desktop lyrics overlay is active,
        -- keep the taskbar Island capsule crisp and compact (song badge only, zero cramped scrolling).
        if mode == "listening" then
            compact_text = "识曲中…"
        elseif mode == "captions" then
            compact_text = "实时字幕"
        elseif title ~= "" then
            compact_text = truncate_utf8(title, 10)
        else
            compact_text = "桌面歌词"
        end
    elseif mode == "listening" then
        compact_text = "视频识曲中…"
    elseif mode == "lyrics" then
        if cfg.compact_lyrics ~= false and line ~= "" then
            compact_text = line
        elseif title ~= "" and s.anchored == false then
            compact_text = truncate_utf8(title, 10) .. " · 定位中…"
        elseif title ~= "" then
            compact_text = title
        else
            compact_text = "定位歌词中…"
        end
    elseif mode == "asr" then
        if cfg.compact_lyrics ~= false and line ~= "" then
            compact_text = line
        elseif title ~= "" then
            compact_text = title
        else
            compact_text = "实时听歌中…"
        end
    elseif mode == "captions" and caption ~= "" then
        compact_text = caption
    else
        compact_text = title ~= "" and title or "视频歌词"
    end

    local glyph = mode == "captions" and "CC" or "♪"
    local leading = ui.hstack {
        spacing = 5,
        ui.text(glyph, { style = "title", color = accent }),
        ui.text(compact_text, {
            key = "vl-compact",
            style = "title",
            color = (mode == "lyrics" or mode == "asr") and accent or nil,
            transition = "none",
            frame = { min_w = 36, max_w = overlay_on and 108 or 156, h = 20 },
            scroll = overlay_on and nil or { mode = "bounce", delay_ms = 500, end_delay_ms = 500 },
        }),
    }

    local header_title
    local strat = s.syncStrategy or ""
    if (mode == "lyrics" or mode == "asr") and title ~= "" then
        local tag = strat == "pinyin-live" and " · 现场拼音"
            or strat == "browser-clock" and " · 精准同步"
            or mode == "asr" and " · 现场" or ""
        header_title = artist ~= "" and (truncate_utf8(title, 14) .. " · " .. truncate_utf8(artist, 8) .. tag) or (truncate_utf8(title, 20) .. tag)
    elseif mode == "asr" then
        header_title = "实时听写歌词 · SenseVoice"
    elseif mode == "captions" then
        header_title = strat == "browser-cc" and "原片实时字幕" or "视频实时字幕 · Win11"
    elseif mode == "listening" then
        header_title = "正在识别视频原曲…"
    else
        header_title = "视频歌词 · 待识别"
    end

    local body_rows = { spacing = 4, align = "center", frame = { w = "fill" } }
    if mode == "lyrics" and s.anchored == false then
        body_rows[#body_rows + 1] = ui.text("已加载官方歌词，正在听唱句精准定位（不会显示乱码）…", {
            style = "caption",
            color = accent,
        })
    end
    if (mode == "lyrics" or mode == "asr") and type(s.window) == "table" and #s.window > 0 then
        for i, row in ipairs(s.window) do
            if type(row) == "table" and type(row.text) == "string" and row.text ~= "" then
                local is_active = row.active == true
                body_rows[#body_rows + 1] = ui.text(clean_line(row.text), {
                    key = "vl-row-" .. tostring(row.index or i),
                    style = is_active and "title" or "caption",
                    color = is_active and accent or C.text.secondary,
                    scroll = is_active and { mode = "bounce", delay_ms = 500, end_delay_ms = 500 } or nil,
                })
                if is_active and cfg.show_translation and type(row.translation) == "string" and row.translation ~= "" then
                    body_rows[#body_rows + 1] = ui.text(clean_line(row.translation), {
                        key = "vl-tr-" .. tostring(row.index or i),
                        style = "caption",
                        color = C.text.tertiary,
                    })
                end
            end
        end
    elseif mode == "asr" then
        body_rows[#body_rows + 1] = ui.text("正在实时聆听视频人声，唱到下一句即刻显示…", {
            style = "caption",
            color = C.text.secondary,
        })
    elseif mode == "captions" then
        body_rows[#body_rows + 1] = ui.text(caption ~= "" and caption or "等待实时字幕输出…", {
            style = "title",
            color = accent,
            scroll = { mode = "bounce", delay_ms = 500, end_delay_ms = 500 },
        })
    elseif mode == "listening" then
        body_rows[#body_rows + 1] = ui.text("正在通过 WASAPI 系统内录抓取 4.5 秒音频指纹…", {
            style = "caption",
            color = C.text.secondary,
        })
    else
        local msg = clean_line(s.error)
        if msg == "" then msg = "未匹配到原曲（可能是口播或翻唱），可重试识曲或开启实时字幕" end
        body_rows[#body_rows + 1] = ui.text(msg, { style = "caption", color = C.text.secondary })
    end

    local overlay_btns = { spacing = 4 }
    overlay_btns[#overlay_btns + 1] = action_btn("vl-ov-toggle", overlay_on and "隐藏浮窗" or "桌面歌词", function()
        overlay_cmd(overlay_on and "hide" or "show", nil, overlay_on and "已隐藏桌面浮窗" or "已开启桌面浮窗")
    end)
    overlay_btns[#overlay_btns + 1] = action_btn("vl-ov-lock", "解锁/穿透", function()
        overlay_cmd("toggle_lock", nil, "已切换鼠标穿透")
    end)
    overlay_btns[#overlay_btns + 1] = action_btn("vl-ov-top", "置顶", function()
        overlay_cmd("position", "top", "浮窗已移至屏幕顶部")
    end)
    overlay_btns[#overlay_btns + 1] = action_btn("vl-ov-bot", "置底", function()
        overlay_cmd("position", "bottom", "浮窗已移至任务栏上方")
    end)
    body_rows[#body_rows + 1] = ui.hstack(overlay_btns)

    local buttons = { spacing = 4 }
    buttons[#buttons + 1] = action_btn("vl-rec", "重新识曲", trigger_recognize, accent)
    if mode == "lyrics" then
        buttons[#buttons + 1] = action_btn("vl-minus", "-0.5s", function() nudge(-0.5) end)
        buttons[#buttons + 1] = action_btn("vl-plus", "+0.5s", function() nudge(0.5) end)
    end
    local cap_on = s.liveCaptionsRunning == true
    buttons[#buttons + 1] = action_btn("vl-cap", cap_on and "关闭字幕" or "实时字幕", function()
        toggle_captions(cap_on)
    end)
    body_rows[#body_rows + 1] = ui.hstack(buttons)

    local trailing_tag = nil
    if s.hint and s.hint ~= "" then
        trailing_tag = ui.text(s.hint, { style = "caption", color = C.text.secondary })
    elseif mode == "lyrics" and type(s.offsetDeltaSec) == "number" and math.abs(s.offsetDeltaSec) >= 0.05 then
        trailing_tag = ui.text(string.format("%+.1fs", s.offsetDeltaSec), { style = "caption", color = C.text.tertiary })
    end

    return {
        active = mode == "lyrics" or mode == "asr" or mode == "captions" or mode == "listening",
        minimal = ui.text(glyph, { color = accent }),
        compact = {
            leading = leading,
            trailing = ui.text((mode == "lyrics" or mode == "asr") and (s.playing == false and "❚❚" or "") or "", { style = "caption", color = C.text.tertiary }),
        },
        expanded = {
            size = "l",
            center = ui.text(header_title, { style = "title" }),
            trailing = trailing_tag,
            bottom = ui.vstack(body_rows),
        },
    }
end

local function reschedule(ms)
    if stopped or ms == current_ms then return end
    current_ms = ms
    if timer then timer:cancel() end
    timer = island.every(current_ms, function()
        if not stopped and not pending then
            -- defined below
            _G.__undef_vl_poll()
        end
    end)
end

local function apply_state(data)
    if type(data) ~= "table" or data.active ~= true then
        if act then act:finish(); act = nil end
        reschedule(1800)
        return
    end
    local fast = data.mode == "lyrics" or data.mode == "asr" or data.mode == "captions" or data.mode == "listening"
    reschedule(fast and 250 or 1800)
    local accent = C.adaptive(cfg.accent or "#FF6B9D")
    data.desktopOverlay = data.desktopOverlay == true
    data.hint = act and act.state.hint or ""
    if not act then
        act = island.activity {
            id = activity_id,
            channel = "lyrics",
            priority = 76,
            accent = accent,
            state = data,
            view = build_view,
        }
    else
        act:set(data)
    end
end

local function poll()
    if stopped or pending then return end
    sync_auto_setting()
    pending = http.request_async({
        url = hub,
        method = "GET",
        proxy = "",
        follow_redirects = false,
        timeout_ms = 2000,
    }, function(reply)
        pending = nil
        if stopped then return end
        if not reply or reply.status ~= 200 or type(reply.body) ~= "string" then
            if act then act:finish(); act = nil end
            reschedule(2500)
            return
        end
        local ok, data = pcall(json_decode, reply.body)
        if not ok or type(data) ~= "table" then return end
        apply_state(data)
    end)
end

_G.__undef_vl_poll = poll

island.preview(function(req)
    if req.kind ~= "activity" or req.channel ~= "lyrics" then return end
    return {
        accent = C.adaptive(cfg.accent or "#FF6B9D"),
        view = build_view {
            active = true,
            mode = "lyrics",
            playing = true,
            track = { title = "起风了", artist = "买辣椒也用券" },
            currentLine = "我曾难自拔于世界之大",
            window = {
                { index = 1, text = "这一路上走走停停", active = false },
                { index = 2, text = "我曾难自拔于世界之大", active = true },
                { index = 3, text = "也沉溺于其中梦话", active = false },
            },
            liveCaptionsRunning = false,
            offsetDeltaSec = 0,
            hint = "",
        },
    }
end)

island.on("settings", function(settings)
    cfg = settings
    last_auto_synced = nil
    sync_auto_setting()
    if act then act:set {} end
end)

poll()
timer = island.every(current_ms, poll)

island.on("unload", function()
    stopped = true
    _G.__undef_vl_poll = nil
    if timer then timer:cancel(); timer = nil end
    if pending then pending(); pending = nil end
    for _, cancel in pairs(posts) do cancel() end
    if act then act:finish(); act = nil end
end)
