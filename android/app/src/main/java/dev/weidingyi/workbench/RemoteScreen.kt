package dev.weidingyi.workbench

import android.app.Activity
import android.os.SystemClock
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.isSpecified
import androidx.compose.ui.layout.onSizeChanged
import kotlinx.coroutines.channels.Channel
import kotlin.math.roundToInt
import android.content.pm.ActivityInfo
import android.graphics.BitmapFactory
import android.webkit.*
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.*
import androidx.compose.ui.unit.*
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.*
import androidx.lifecycle.*
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.*
import okhttp3.HttpUrl.Companion.toHttpUrl

@Composable
fun RemoteScreen() {
    var section by remember { mutableIntStateOf(0) }
    val n = nav
    Column(Modifier.fillMaxSize()) {
        if (!n.full)
            Box(Modifier.padding(12.dp)) {
                Segments(listOf("触屏控屏", "MeshCentral\n外部远控", "硬件与终端"), section) { section = it }
            }
        when (section) {
            0 -> TouchScreen()
            1 -> Sidecars()
            else -> Hardware()
        }
    }
}

@Composable
fun TouchScreen() {
    val n = nav
    val h = hub
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    val owner = LocalLifecycleOwner.current
    var image by remember { mutableStateOf<ImageBitmap?>(null) }
    var paused by remember { mutableStateOf(false) }
    var streaming by remember { mutableStateOf(true) }
    var fps by remember { mutableIntStateOf(8) }
    var measured by remember { mutableIntStateOf(0) }
    var connected by remember { mutableStateOf(false) }
    var fallback by remember { mutableStateOf(false) }
    var drag by remember { mutableStateOf(false) }
    var speed by remember { mutableIntStateOf(1) }
    var latency by remember { mutableLongStateOf(0L) }
    var pad by remember { mutableStateOf(false) }
    var keys by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var text by remember { mutableStateOf("") }
    var move by remember { mutableStateOf(false) }
    DisposableEffect(n.full) {
        val a = c as Activity
        val controller = WindowCompat.getInsetsController(a.window, a.window.decorView)
        val bars = WindowInsetsCompat.Type.systemBars()
        if (n.full) {
            a.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            controller.systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(bars)
        }
        onDispose {
            controller.show(bars)
            a.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
    }
    LaunchedEffect(paused, streaming, fps, speed, owner, h) {
        if (paused) return@LaunchedEffect
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            var retryAt = 0L
            fallback = false
            suspend fun display(bytes: ByteArray, start: Long) {
                image = withContext(Dispatchers.IO) {
                    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                    require(bounds.outWidth > 0 && bounds.outHeight > 0)
                    require(bounds.outWidth.toLong() * bounds.outHeight <= 33554432L)
                    requireNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size)).asImageBitmap()
                }
                latency = SystemClock.elapsedRealtime() - start
                failed = false
            }
            while (isActive) {
                val start = SystemClock.elapsedRealtime()
                if (streaming && start >= retryAt) {
                    var window = 0L
                    var count = 0
                    var previous = start
                    measured = 0
                    try {
                        h.frames(fps).collect { bytes ->
                            display(bytes, previous)
                            connected = true
                            fallback = false
                            val now = SystemClock.elapsedRealtime()
                            if (window == 0L) window = now
                            else count++
                            if (now - window >= 1000L) {
                                measured = (1000f * count / (now - window)).roundToInt()
                                window = now
                                count = 0
                            }
                            previous = now
                        }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        fallback = true
                        retryAt = SystemClock.elapsedRealtime() +
                            if (e is HttpFailure && e.status == 404) 60000L else 10000L
                    } finally {
                        connected = false
                    }
                    continue
                }
                try {
                    display(h.bytes("remote/screenshot?t=${System.currentTimeMillis()}"), start)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    failed = true
                }
                val period = if (failed) 2000L else listOf(400L, 1000L, 2000L)[speed]
                delay((period - (SystemClock.elapsedRealtime() - start)).coerceAtLeast(1L))
            }
        }
    }
    // Drain input in order. Merge adjacent motion while waiting for the network.
    val queue = remember { ArrayDeque<Obj>() }
    val wake = remember { Channel<Unit>(Channel.CONFLATED) }
    fun send(body: Obj) {
        if (queue.size >= 64) {
            c.tip("输入积压，请检查连接")
            return
        }
        queue.addLast(body)
        wake.trySend(Unit)
    }
    fun relative(delta: Offset) {
        val previous = queue.lastOrNull()?.takeIf { it.s("type") == "move_rel" }
        if (previous != null) queue.removeLast()
        send(obj("type" to "move_rel",
            "dx" to (delta.x + (previous?.number("dx") ?: 0.0)),
            "dy" to (delta.y + (previous?.number("dy") ?: 0.0))))
    }
    LaunchedEffect(h) {
        var nextMove = 0L
        var remainder = Offset.Zero
        for (signal in wake) {
            while (queue.isNotEmpty()) {
                val moving = queue.first().s("type") == "move_rel"
                if (moving) delay((nextMove - SystemClock.elapsedRealtime()).coerceAtLeast(0))
                var body = queue.removeFirst()
                if (moving) {
                    val shift = remainder + Offset(body.number("dx").toFloat(), body.number("dy").toFloat())
                    val dx = shift.x.roundToInt()
                    val dy = shift.y.roundToInt()
                    remainder = shift - Offset(dx.toFloat(), dy.toFloat())
                    if (dx == 0 && dy == 0) continue
                    body = obj("type" to "move_rel", "dx" to dx, "dy" to dy)
                    nextMove = SystemClock.elapsedRealtime() + 45L
                }
                try {
                    h.api("remote/input", body)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    queue.clear()
                    c.tip("远程输入失败")
                }
            }
        }
    }

    @Composable
    fun Frame() {
        val frame = image
        if (frame == null) {
            Hint(if (failed) "画面获取失败，正在重试" else "等待电脑画面…")
            return
        }
        var scale by remember(frame.width, frame.height) { mutableFloatStateOf(1f) }
        var pan by remember(frame.width, frame.height) { mutableStateOf(Offset.Zero) }
        Box(Modifier.aspectRatio(frame.width.toFloat() / frame.height)
            .clipToBounds()
            .onSizeChanged { scale = 1f; pan = Offset.Zero }
            .pointerInput(frame.width, frame.height, pad, drag, move, failed) {
                if (failed) return@pointerInput
                var pending: Job? = null
                var lastTap = Offset.Zero
                try {
                    awaitEachGesture {
                        val down = awaitFirstDown()
                        down.consume()
                        var transformed = false
                        var dragged = false
                        var multi = false
                        do {
                            val event = awaitPointerEvent()
                            val first = event.changes.first()
                            val fingers = event.changes.count { it.pressed }
                            if (fingers > 1) multi = true
                            if ((first.position - down.position).getDistance() > viewConfiguration.touchSlop)
                                dragged = true
                            if (drag && dragged && !multi) {
                                if (first.isConsumed) break
                                first.consume()
                                if (fingers == 0) {
                                    val (x, y) = normalizeZoomed(down.position.x, down.position.y,
                                        size.width, size.height, scale, pan.x, pan.y)
                                    val (x2, y2) = normalizeZoomed(first.position.x, first.position.y,
                                        size.width, size.height, scale, pan.x, pan.y)
                                    send(obj("type" to "drag", "x" to x, "y" to y, "x2" to x2, "y2" to y2))
                                }
                            } else if (multi || (dragged && (pad || scale > 1f))) {
                                val delta = if (!transformed && !multi) first.position - down.position
                                    else event.calculatePan()
                                if (pad && !multi) {
                                    if (delta != Offset.Zero) relative(delta)
                                } else if (fingers > 0 && (!multi || fingers > 1)) {
                                    val center = Offset(size.width / 2f, size.height / 2f)
                                    val focus = event.calculateCentroid(useCurrent = false)
                                    if (focus.isSpecified) {
                                        val next = (scale * event.calculateZoom()).coerceIn(1f, 4f)
                                        val shifted = pan + delta + (focus - center - pan) * (1f - next / scale)
                                        val limit = center * (next - 1f)
                                        pan = Offset(shifted.x.coerceIn(-limit.x, limit.x),
                                            shifted.y.coerceIn(-limit.y, limit.y))
                                        scale = next
                                    }
                                }
                                transformed = true
                                event.changes.forEach { it.consume() }
                            } else if (event.changes.any { it.isConsumed }) break
                            if (fingers == 0 && !transformed && !dragged) {
                                first.consume()
                                val pos = first.position
                                val (x, y) = normalizeZoomed(pos.x, pos.y, size.width, size.height, scale, pan.x, pan.y)
                                fun click(type: String) {
                                    send(obj("type" to type, "x" to x.takeUnless { pad }, "y" to y.takeUnless { pad }))
                                }
                                when {
                                    first.uptimeMillis - down.uptimeMillis >= viewConfiguration.longPressTimeoutMillis ->
                                        click("right_click")
                                    pending?.isActive == true && (pos - lastTap).getDistance() < viewConfiguration.touchSlop * 3 -> {
                                        pending?.cancel()
                                        click("double_click")
                                    }
                                    else -> {
                                        lastTap = pos
                                        val timeout = viewConfiguration.doubleTapTimeoutMillis
                                        pending = scope.launch {
                                            delay(timeout)
                                            click(if (move && !pad && !drag) "move" else "click")
                                        }
                                    }
                                }
                            }
                        } while (fingers > 0)
                    }
                } finally { pending?.cancel() }
            }) {
            Image(frame, "电脑桌面", Modifier.matchParentSize().graphicsLayer {
                scaleX = scale
                scaleY = scale
                translationX = pan.x
                translationY = pan.y
            }, contentScale = ContentScale.FillBounds)
            Row(Modifier.align(Alignment.TopEnd).padding(6.dp)
                .background(Color.Black.copy(alpha = .68f), CircleShape).padding(9.dp, 4.dp),
                verticalAlignment = Alignment.CenterVertically) {
                if (connected && !paused) Dot(Color(0xFF30D158))
                Text(when {
                    paused -> "暂停"
                    failed -> "已断开"
                    connected -> "  LIVE · ${if (measured == 0) "…" else measured.toString()} FPS · $latency ms"
                    streaming && !fallback -> "连接中…"
                    else -> "快照 · $latency ms"
                }, color = Color.White, fontSize = 12.sp)
            }
        }
    }
    @Composable
    fun MouseButtons() {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            listOf("左键", "双击", "右键", "滚轮↑", "滚轮↓").forEachIndexed { i, label ->
                FilledTonalButton({
                    if (i < 3) send(obj("type" to listOf("click", "double_click", "right_click")[i]))
                    else send(obj("type" to "scroll", "delta" to if (i == 3) 120 else -120))
                }, Modifier.weight(1f).heightIn(min = 52.dp), contentPadding = PaddingValues(2.dp)) {
                    Text(label, fontSize = 14.sp)
                }
            }
        }
    }
    if (n.full) {
        Column(Modifier.fillMaxSize().background(Color.Black)) {
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                Frame()
                TextButton({ n.full = false }, Modifier.align(Alignment.TopStart)
                    .background(Color.Black.copy(alpha = .55f), CircleShape)) { Text("退出", color = Color.White) }
            }
            if (pad) MouseButtons()
        }
    } else Page {
        Segments(listOf("实时流 MJPEG", "省流快照"), if (streaming) 0 else 1) { streaming = it == 0 }
        Segments(listOf("直接触屏", "虚拟触控板", "拖拽模式"), if (pad) 1 else if (drag) 2 else 0) {
            pad = it == 1
            drag = it == 2
            move = false
        }
        Frame()
        if (failed) Text("画面已失效", color = p.bad)
        if (pad) MouseButtons()
        if (streaming && fallback) Hint("实时流不可用，已切换快照，稍后自动重连")
        Hint(if (drag) "单指拖拽远程对象，松手执行 · 双指缩放和平移" else if (pad) "滑动画面移动指针 · 双指缩放和平移" else "轻点单击 · 双击打开 · 长按右键 · 双指缩放，放大后可拖动")
        if (streaming) Segments(listOf("4 FPS", "8 FPS", "12 FPS"), fps / 4 - 1) { fps = (it + 1) * 4 }
        else Segments(listOf("极速 0.4s", "流畅 1s", "省流 2s"), speed) { speed = it }
        Strip {
            Button({ paused = !paused }) { Text(if (paused) "继续" else "暂停") }
            OutlinedButton({ n.full = true }) { Text("横屏全屏") }
            FilterChip(keys, { keys = !keys }, { Text(if (keys) "收起快捷键" else "快捷键") })
        }
        if (!pad) Strip {
            if (!drag) FilterChip(move, { move = !move }, { Text("移动指针") })
            listOf(120, -120).forEach { d ->
                OutlinedButton({ send(obj("type" to "scroll", "delta" to d)) }) {
                    Text(if (d > 0) "向上滚动" else "向下滚动")
                }
            }
        }
        if (keys) {
            val arrows = mapOf("↑" to "Up", "↓" to "Down", "←" to "Left", "→" to "Right")
            listOf(listOf("Win", "Win+D", "Esc", "Enter", "Backspace"),
                listOf("Alt+Tab", "Ctrl+C", "Ctrl+V", "Ctrl+Z", "Ctrl+S"), arrows.keys.toList()).forEach { group ->
                Strip {
                    group.forEach { key ->
                        OutlinedButton({ send(obj("type" to "key", "key" to (arrows[key] ?: key))) }) { Text(key) }
                    }
                }
            }
        }
        Field("直接输入中文或其他文字", text, multi = true) { text = it }
        Button(
            {
                c.launchTask(scope) {
                    h.api("remote/input", obj("type" to "text", "text" to text))
                    text = ""
                }
            },
            enabled = text.isNotEmpty(),
        ) {
            Text("发送到电脑")
        }
    }
}

@Composable
fun Sidecars() {
    val h = hub
    val c = LocalContext.current
    val host by h.active.collectAsState()
    val data = remote("remote/sidecars")
    val mesh =
        data.rows("sidecars").firstOrNull { it.s("id").equals("meshcentral", true) }
            ?: data.o("meshcentral")
    val path = mesh.s("embedUrl", "/proxy/meshcentral/")
    val base = host.toHttpUrl()
    fun trusted(url: String) =
        runCatching {
                url.toHttpUrl().let {
                    it.scheme == base.scheme && it.host == base.host && it.port == base.port
                }
            }
            .getOrDefault(false)
    val url = base.resolve(path)?.toString().orEmpty()
    Column(Modifier.padding(12.dp).padding(bottom = 80.dp)) {
        Strip {
            mapOf("UU远程" to "com.netease.uu.remote", "RustDesk" to "com.carriez.flutter_hbb")
                .forEach { (name, pkg) ->
                    OutlinedButton({
                        runCatching {
                                c.startActivity(
                                    requireNotNull(c.packageManager.getLaunchIntentForPackage(pkg))
                                )
                            }
                            .onFailure { c.tip("未安装或无法启动 $name") }
                    }) {
                        Text(name)
                    }
                }
        }
        Hint(
            "MeshCentral · " +
                if (mesh.s("reachable") == "true") "在线 · 双指缩放"
                else if (mesh.s("configured") == "true") "离线"
                else "未配置"
        )
        if (trusted(url))
            key(url) {
                AndroidView(
                    factory = { context ->
                        val cm = CookieManager.getInstance()
                        cm.setAcceptCookie(true)
                        val secureAttr = if (base.isHttps) "; Secure" else ""
                        cm.setCookie(
                            base.toString(),
                            "symhub_session=${h.config.token}; Path=/; SameSite=Strict$secureAttr",
                        )
                        cm.flush()
                        WebView(context).apply {
                            settings.javaScriptEnabled = true
                            settings.domStorageEnabled = true
                            settings.allowFileAccess = false
                            settings.allowContentAccess = false
                            settings.setSupportZoom(true)
                            settings.builtInZoomControls = true
                            settings.displayZoomControls = false
                            cm.setAcceptThirdPartyCookies(this, true)
                            webViewClient =
                                object : WebViewClient() {
                                    override fun shouldOverrideUrlLoading(
                                        view: WebView,
                                        request: WebResourceRequest,
                                    ) = !trusted(request.url.toString())
                                }
                            loadUrl(url, mapOf("Authorization" to "Bearer ${h.config.token}"))
                        }
                    },
                    modifier = Modifier.fillMaxSize(),
                    onRelease = {
                        it.stopLoading()
                        it.destroy()
                    },
                )
            }
        else Text("已拦截非 Hub 来源的嵌入地址", color = p.bad)
    }
}

fun Obj.ifEmptyObj(other: () -> Obj) = if (isEmpty()) other() else this

@Composable
fun Hardware() {
    val h = hub
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    var command by remember { mutableStateOf("") }
    var cwd by remember { mutableStateOf("") }
    var pending by remember { mutableStateOf("") }
    var result by remember { mutableStateOf("") }
    var running by remember { mutableStateOf(false) }
    Page {
        val m = remote("system/metrics", interval = 5000)
        Bento {
            Heading(m.s("hostname", "硬件监视"))
            Hint(m.o("cpu").s("model") + " · " + m.s("platform"))
            (listOf("CPU" to m.o("cpu"), "RAM" to m.o("memory")) +
                    m.rows("disks").map { it.s("name") to it })
                .forEach { (label, v) ->
                    val used = v.number("percent").toInt()
                    Text("$label   $used%")
                    Bar(used / 100f, if (used > 90) p.bad else p.accent)
                }
            Hint("GPU  " + (m["gpu"]?.toString() ?: "—"))
            Fold(
                "高占用进程",
                m.rows("topProcesses").joinToString("\n") {
                    "${it.s("name")}  CPU ${it.s("cpu")}%  RAM ${it.s("memory")}"
                },
            )
        }
        Strip {
            mapOf(
                    "静音" to "volume_mute",
                    "播放 / 暂停" to "media_play_pause",
                    "下一首" to "media_next",
                    "锁屏" to "lock",
                )
                .forEach { (title, action) ->
                    OutlinedButton({
                        if (action == "lock") pending = action
                        else c.launchTask(scope) { h.api("remote/action", obj("action" to action)) }
                    }) {
                        Text(title)
                    }
                }
        }
        Bento {
            Heading("终端")
            Field("工作目录（可选）", cwd) { cwd = it }
            Field("命令", command, multi = true) { command = it }
            Button({ pending = "exec" }, enabled = !running && command.isNotBlank()) {
                Text(if (running) "执行中…" else "执行命令")
            }
            androidx.compose.foundation.text.selection.SelectionContainer {
                Text(result, fontFamily = FontFamily.Monospace)
            }
        }
    }
    if (pending != "") {
        val lock = pending == "lock"
        AlertDialog(
            onDismissRequest = { pending = "" },
            title = { Text(if (lock) "确认锁定电脑？" else "确认执行命令？") },
            text = { Text(h.active.value + if (lock) "" else "\n$cwd\n$command") },
            dismissButton = { TextButton({ pending = "" }) { Text("取消") } },
            confirmButton = {
                Button({
                    pending = ""
                    c.launchTask(scope) {
                        if (lock) h.api("remote/action", obj("action" to "lock", "confirm" to true))
                        else {
                            running = true
                            try {
                                val r =
                                    h.api(
                                        "remote/exec",
                                        obj(
                                            "command" to command,
                                            "cwd" to cwd.ifBlank { null },
                                            "confirm" to true,
                                        ),
                                    )
                                result =
                                    "${r.s("stdout")}\n${r.s("stderr")}\n退出码 ${r.s("exitCode")} · ${r.s("durationMs")} ms"
                            } finally {
                                running = false
                            }
                        }
                    }
                }) {
                    Text("确认")
                }
            },
        )
    }
}
