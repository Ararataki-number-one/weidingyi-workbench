package dev.weidingyi.workbench

import android.app.Activity
import android.content.pm.ActivityInfo
import android.graphics.BitmapFactory
import android.webkit.*
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.filled.*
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
    var seconds by remember { mutableIntStateOf(2) }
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
    LaunchedEffect(paused, seconds, owner) {
        if (!paused)
            owner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
                while (isActive) {
                    try {
                        val bytes = h.bytes("remote/screenshot?t=${System.currentTimeMillis()}")
                        image =
                            withContext(Dispatchers.Default) {
                                BitmapFactory.decodeByteArray(bytes, 0, bytes.size).asImageBitmap()
                            }
                        failed = false
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        failed = true
                    }
                    delay(seconds * 1000L)
                }
            }
    }
    fun send(body: Obj) {
        c.launchTask(scope) { h.api("remote/input", body) }
    }
    @Composable
    fun Frame() {
        val frame = image
        if (frame == null) Hint(if (failed) "画面获取失败，正在重试" else "等待电脑画面…")
        else
            Image(
                frame,
                "电脑桌面",
                Modifier.aspectRatio(frame.width.toFloat() / frame.height).pointerInput(
                    frame.width,
                    frame.height,
                    move,
                    failed,
                ) {
                    fun click(type: String, pos: Offset) {
                        if (failed) return
                        val (x, y) = normalize(pos.x, pos.y, size.width, size.height)
                        send(obj("type" to type, "x" to x, "y" to y))
                    }
                    detectTapGestures(
                        onTap = { click(if (move) "move" else "click", it) },
                        onDoubleTap = { click("double_click", it) },
                        onLongPress = { click("right_click", it) },
                    )
                },
                contentScale = ContentScale.FillBounds,
            )
    }
    if (n.full)
        Box(Modifier.fillMaxSize().background(Color.Black), contentAlignment = Alignment.Center) {
            Frame()
            TextButton(
                { n.full = false },
                Modifier.align(Alignment.TopEnd)
                    .background(Color.Black.copy(alpha = .55f), CircleShape),
            ) {
                Text("退出", color = Color.White)
            }
        }
    else
        Page {
            Frame()
            if (failed) Text("画面已失效", color = p.bad)
            Hint("轻点单击 · 双击打开 · 长按右键")
            Strip {
                Button({ paused = !paused }) { Text(if (paused) "继续" else "暂停") }
                (1..3).forEach { FilterChip(seconds == it, { seconds = it }, { Text("${it}s") }) }
                OutlinedButton({ n.full = true }) { Text("横屏全屏") }
            }
            Strip {
                FilterChip(move, { move = !move }, { Text("移动指针") })
                listOf(120, -120).forEach { d ->
                    OutlinedButton({ send(obj("type" to "scroll", "delta" to d)) }) {
                        Text(if (d > 0) "向上滚动" else "向下滚动")
                    }
                }
            }
            Strip {
                listOf("Win", "Esc", "Enter", "Backspace", "Alt+Tab").forEach { key ->
                    OutlinedButton({ send(obj("type" to "key", "key" to key)) }) { Text(key) }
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
    Column(Modifier.padding(12.dp)) {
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
