package dev.weidingyi.workbench

import android.content.*
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.*
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.unit.*
import androidx.lifecycle.*
import androidx.lifecycle.compose.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

data class Chat(
    val provider: String = "codex",
    val id: String = "",
    val title: String = "新建任务",
    val cwd: String = "",
    val prompt: String = "",
    val job: String = "",
)

fun Obj.chat() =
    Chat(
        s("provider", "codex"),
        s("sessionId", s("conversationId", s("id"))),
        s("title", "对话"),
        s("cwd"),
        job = s("activeJobId", s("runningJobId")),
    )

class Nav {
    var tab by mutableIntStateOf(0)
    var chat by mutableStateOf<Chat?>(null)
    var search by mutableStateOf(false)
    var full by mutableStateOf(false)
    var edit by mutableStateOf(false)

    fun open(item: Chat) {
        search = false
        edit = false
        full = false
        tab = 1
        chat = item
    }

    fun back() {
        when {
            full -> full = false
            edit -> edit = false
            search -> search = false
            chat != null -> chat = null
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
fun remote(path: String, version: Any = 0, interval: Long = 0): Obj {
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
                } catch (_: Exception) {
                    failed = true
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
        navigate(intent)
    }

    private fun navigate(intent: Intent) {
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
                mutableStateOf(ThemeMode.valueOf(pref.getString("theme", "system")!!))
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
                            .background(p.canvas)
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
    BackHandler(n.tab != 0 || n.search || n.chat != null) { n.back() }
    Box(Modifier.fillMaxWidth().weight(1f)) {
        when {
            n.search -> SearchScreen()
            n.chat != null -> key(n.chat) { SessionDetailScreen(n.chat!!) }
            n.tab == 0 -> OverviewScreen()
            n.tab == 1 -> AiScreen()
            n.tab == 2 -> RemoteScreen()
            n.tab == 3 -> DeskBoxScreen()
            else -> SettingsScreen(mode, setMode)
        }
    }
    if (!n.full && !n.search && n.chat == null) CompactDock(n.tab) { n.tab = it }
}
