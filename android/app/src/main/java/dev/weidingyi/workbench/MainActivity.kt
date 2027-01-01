package dev.weidingyi.workbench

import android.content.*
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.*
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import android.os.Build
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.unit.*
import androidx.lifecycle.*
import androidx.lifecycle.compose.*
import kotlinx.coroutines.*

class Nav {
    var chatKey by mutableIntStateOf(0)
    var shared by mutableStateOf("")
    var tab by mutableIntStateOf(0)
    var chat by mutableStateOf<Chat?>(null)
    var search by mutableStateOf(false)
    var full by mutableStateOf(false)
    var edit by mutableStateOf(false)
    var focusUpgrade by mutableStateOf(false)

    fun open(item: Chat) {
        search = false
        edit = false
        full = false
        tab = 0
        chatKey++
        chat = item
    }

    fun back() {
        when {
            full -> full = false
            edit -> edit = false
            search -> search = false
            chat != null -> chat = null
            tab == 4 -> tab = 3
            else -> tab = 0
        }
    }
}

val hub: ConnectionManager
    @Composable get() = checkNotNull(LocalHub.current)
val LocalHub = staticCompositionLocalOf<ConnectionManager?> { null }
val LocalNav = staticCompositionLocalOf { Nav() }
val nav: Nav
    @Composable get() = LocalNav.current

fun Context.tip(message: String) = Toast.makeText(this, message, Toast.LENGTH_SHORT).show()

fun Context.launchTask(scope: CoroutineScope, block: suspend () -> Unit) =
    scope.launch {
        try {
            block()
        } catch (e: CancellationException) {
            throw e
        } catch (e: HttpFailure) {
            tip("请求失败 · HTTP ${e.status}")
        } catch (e: Exception) {
            tip("未能完成，请检查连接与输入")
        }
    }

@Composable
fun remote(path: String, version: Any = 0, interval: Long = 0, optional: Boolean = false): Obj {
    val h = hub
    val owner = LocalLifecycleOwner.current
    var result by remember(path) { mutableStateOf(obj()) }
    var failed by remember(path) { mutableStateOf(false) }
    var retry by remember { mutableIntStateOf(0) }
    LaunchedEffect(path, version, owner, retry) {
        if (path.isEmpty()) return@LaunchedEffect
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            do {
                try {
                    result = h.api(path)
                    failed = false
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    if (optional && e is HttpFailure && e.status == 404) {
                        result = obj()
                        return@repeatOnLifecycle
                    }
                    failed = !optional
                }
                if (interval > 0) delay(interval)
            } while (interval > 0)
        }
    }
    if (failed) TextButton({ retry++ }) { Text("连接失败 · 点此重试", color = p.bad) }
    return result
}

class MainActivity : ComponentActivity() {
    private val route = Nav()

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        navigate(intent)
    }

    private fun navigate(intent: Intent) {
        if (intent.action == Intent.ACTION_SEND) {
            if (intent.type?.substringBefore(';') == "text/plain") {
                route.shared = runCatching {
                    ShareIntent.clean(intent.getCharSequenceExtra(Intent.EXTRA_TEXT)
                        ?: intent.clipData?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text)
                }.getOrDefault("")
                if (route.shared.isEmpty()) tip("分享内容没有可用文字")
            }
            return
        }
        val id = intent.getStringExtra("session") ?: return
        route.open(
            Chat(
                intent.getStringExtra("provider") ?: "codex",
                id,
                "任务详情",
                job = intent.getStringExtra("job").orEmpty(),
            )
        )
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        navigate(intent)
        val pref = getSharedPreferences("ui", MODE_PRIVATE)
        setContent {
            var mode by remember {
                mutableStateOf(
                    runCatching { ThemeMode.valueOf(pref.getString("theme", "obsidianDark")!!) }
                        .getOrDefault(ThemeMode.obsidianDark)
                )
            }
            var loaded by remember { mutableStateOf(false) }
            LaunchedEffect(Unit) {
                withContext(Dispatchers.IO) { Vault.load(applicationContext) }
                loaded = true
            }
            val h by Vault.current.collectAsState()
            Theme(mode) {
                val isLight = p !== dark
                SideEffect {
                    val bars =
                        androidx.core.view.WindowCompat.getInsetsController(
                            window,
                            window.decorView,
                        )
                    bars.isAppearanceLightStatusBars = isLight
                    bars.isAppearanceLightNavigationBars = isLight
                }
                CompositionLocalProvider(LocalNav provides route, LocalHub provides h) {
                    Column(
                        Modifier.fillMaxSize()
                            .background(if (route.chat != null && h != null) p.chat else p.canvas)
                            .safeDrawingPadding()
                            .imePadding()
                    ) {
                        key(h) {
                            if (!loaded) CircularProgressIndicator()
                            else if (h == null || route.edit) PairingScreen(h)
                            else
                                Workbench(mode) {
                                    mode = it
                                    pref.edit().putString("theme", it.name).apply()
                                }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ColumnScope.Workbench(mode: ThemeMode, setMode: (ThemeMode) -> Unit) {
    val n = nav
    val h = hub
    LaunchedEffect(h) { h.updates.check(force = false) }
    BackHandler(n.tab != 0 || n.search || n.chat != null) { n.back() }
    val dock = !n.full && !n.search && n.chat == null && n.tab in tabs.indices
    val layer = if (dock && Build.VERSION.SDK_INT >= 31) rememberGraphicsLayer() else null
    Box(Modifier.fillMaxWidth().weight(1f)) {
        val page = if (layer == null) Modifier else Modifier.drawWithContent {
            layer.record { this@drawWithContent.drawContent() }
            drawLayer(layer)
        }
        Column(page.fillMaxSize()) {
            when {
                n.search -> SearchScreen()
                n.chat != null -> key(n.chatKey) { SessionDetailScreen(n.chat!!) }
                n.tab == 0 -> AiScreen(setMode)
                n.tab == 1 -> RemoteScreen()
                n.tab == 2 -> DeskBoxScreen()
                n.tab == 3 -> OverviewScreen()
                else -> {
                    TextButton({ n.back() }) { Text("‹ 机房") }
                    SettingsScreen(mode, setMode)
                }
            }
        }
        if (dock) Box(Modifier.align(Alignment.BottomCenter)) {
            CompactDock(n.tab, layer) { n.tab = it }
        }
    }
    if (n.shared.isNotBlank()) key(n.shared) { ShareActions(n.shared) }
}

@Composable
private fun ShareActions(text: String) {
    val n = nav
    val h = hub
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    var saving by remember { mutableStateOf(false) }
    fun close() { if (n.shared == text) n.shared = "" }
    fun save(note: Boolean) {
        if (saving) return
        saving = true
        c.launchTask(scope) {
            try {
                if (note) h.api("productivity/notes", obj(
                    "title" to text.lineSequence().first().take(48), "content" to text
                )) else h.api("productivity/clipboard", obj(
                    "text" to text, "source" to "android", "push" to true
                ))
                c.tip(if (note) "已存为便签" else "已推送到电脑")
                close()
            } finally { saving = false }
        }
    }
    AlertDialog(
        onDismissRequest = { if (!saving) close() },
        title = { Text("分享到 Undef") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(text, color = p.sub, maxLines = 3)
                providers.forEachIndexed { index, provider ->
                    TextButton({
                        close()
                        n.open(Chat(provider, prompt = text))
                    }, enabled = !saving) { Text(if (index == 0) "发给 Codex" else "发给 Antigravity") }
                }
                TextButton({ save(false) }, enabled = !saving) { Text("推送到电脑剪贴板") }
                TextButton({ save(true) }, enabled = !saving) { Text("存为 DeskBox 便签") }
            }
        },
        confirmButton = { TextButton({ close() }, enabled = !saving) { Text("取消") } },
    )
}
