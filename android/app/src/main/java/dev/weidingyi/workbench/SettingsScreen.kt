package dev.weidingyi.workbench

import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.*
import androidx.compose.ui.unit.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import java.io.File
import java.util.Locale

@Composable
fun SettingsScreen(mode: ThemeMode, setMode: (ThemeMode) -> Unit) {
    val h = hub
    val n = nav
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    val service = Intent(c, SseMonitorService::class.java)
    val running by SseMonitorService.running.collectAsState()
    val permission =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
            if (it) c.startForegroundService(service) else c.tip("请允许任务通知")
        }
    val active by h.active.collectAsState()
    var disconnect by remember { mutableStateOf(false) }
    Page {
        Heading("设置")
        Bento {
            Text("电脑连接", fontWeight = FontWeight.Bold)
            h.config.hosts.forEach { host ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(
                        active == host,
                        {
                            c.launchTask(scope) {
                                val check =
                                    ConnectionManager(
                                        Pairing(
                                            if (host == h.config.lan) host else "",
                                            if (host == h.config.tunnel) host else "",
                                            h.config.token,
                                        )
                                    )
                                try {
                                    require(
                                        check.api("health").o("auth").s("authenticated") == "true"
                                    )
                                    Vault.store(c.applicationContext, h.config, host)
                                    c.stopService(service)
                                } finally {
                                    check.close()
                                }
                            }
                        },
                    )
                    Text(host, Modifier.weight(1f))
                }
            }
            Strip {
                TextButton({ n.edit = true }) { Text("编辑地址 / 重新扫码") }
                TextButton({ disconnect = true }) { Text("断开连接", color = p.bad) }
            }
        }
        Bento {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("后台任务通知", Modifier.weight(1f))
                Switch(
                    running,
                    { on ->
                        if (!on) c.stopService(service)
                        else if (Build.VERSION.SDK_INT >= 33)
                            permission.launch(android.Manifest.permission.POST_NOTIFICATIONS)
                        else c.startForegroundService(service)
                    },
                )
            }
            Hint("监听任务完成与异常。Android 15 的后台同步有时长限制，服务停止后可在此重新开启。")
        }
        Heading("外观")
        ThemeMode.entries.forEach { item ->
            val swatch = palette(item)
            Surface(
                Modifier.fillMaxWidth().clickable { setMode(item) },
                color = swatch.card,
                shape = RoundedCornerShape(14.dp),
                border =
                    BorderStroke(
                        if (item == mode) 1.75.dp else .75.dp,
                        if (item == mode) swatch.accent else swatch.line,
                    ),
            ) {
                Row(
                    Modifier.padding(16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(item.title, Modifier.weight(1f), color = swatch.ink, fontWeight = FontWeight.Medium)
                    listOf(swatch.canvas, swatch.brandSolid, swatch.good, swatch.warn).forEach {
                        Box(Modifier.size(16.dp).background(it, CircleShape).border(.5.dp, swatch.lineStrong, CircleShape))
                    }
                }
            }
        }
        UpgradeCard(h)
    }
    if (disconnect)
        AlertDialog(
            onDismissRequest = { disconnect = false },
            title = { Text("断开并清除配对信息？") },
            dismissButton = { TextButton({ disconnect = false }) { Text("取消") } },
            confirmButton = {
                TextButton({
                    c.stopService(service)
                    clearSessionData()
                    n.tab = 0
                    Vault.clear(c)
                }) {
                    Text("断开")
                }
            },
        )
}

// One result per paired connection, shared by the workbench, overview and settings.
internal class UpdateSession(private val connection: ConnectionManager) {
    var info by mutableStateOf<UpdateInfo?>(null)
        private set
    var checking by mutableStateOf(false)
        private set
    var ready by mutableStateOf<File?>(null)
    var error by mutableStateOf("")
    var needsPermission by mutableStateOf(false)
    private var attempted = false

    suspend fun check(force: Boolean) {
        if (checking || (!force && attempted)) return
        checking = true
        error = ""
        try {
            val result = checkForUpdate(connection, BuildConfig.VERSION_NAME, force)
            if (info?.tag != result.tag || info?.expectedSha256 != result.expectedSha256) {
                ready = null
                needsPermission = false
            }
            info = result
            attempted = true
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            attempted = true
            if (force) error = "检查更新失败，请检查电脑连接或网络后重试"
        } finally {
            checking = false
        }
    }
}

private fun mb(bytes: Long) = String.format(Locale.US, "%.1f", bytes / 1048576.0)

@Composable
private fun DownloadStatus(progress: DownloadProgress, cancel: () -> Unit) {
    val (downloaded, total, verifying) = progress
    if (verifying || total <= 0) {
        LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
    } else {
        LinearProgressIndicator(
            progress = { progress.percent / 100f },
            modifier = Modifier.fillMaxWidth(),
        )
    }
    Text(
        when {
            verifying -> "正在校验 SHA-256…"
            total > 0 -> "下载中 ${progress.percent}% · ${mb(downloaded)} / ${mb(total)} MB"
            else -> "下载中 · ${mb(downloaded)} MB"
        },
        fontSize = 14.sp,
    )
    TextButton(onClick = cancel) { Text("取消下载") }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun UpgradeCard(h: ConnectionManager) {
    val state = h.updates
    val info = state.info
    val c = LocalContext.current
    val n = nav
    val scope = rememberCoroutineScope()
    val owner = LocalLifecycleOwner.current
    val request = remember { BringIntoViewRequester() }
    val updates = remember { MutableStateFlow(DownloadProgress(0, 0)) }
    val progress by updates.collectAsState()
    var download by remember { mutableStateOf<Job?>(null) }
    val ready = state.ready
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        if (state.needsPermission && c.packageManager.canRequestPackageInstalls()) {
            state.needsPermission = false
        }
    }
    LaunchedEffect(Unit) {
        if (n.focusUpgrade) {
            withFrameNanos { }
            request.bringIntoView()
            n.focusUpgrade = false
        }
    }

    fun install(file: File) {
        state.error = ""
        try {
            state.needsPermission = installApk(c, file) == InstallOutcome.NEEDS_PERMISSION
        } catch (e: UpdateFailure) {
            state.ready = null
            state.error = e.message.orEmpty()
        } catch (_: Exception) {
            state.error = "无法打开系统安装器或授权页面，请检查系统设置"
        }
    }

    fun startDownload(release: UpdateInfo) {
        if (download != null || state.checking) return
        state.error = ""
        state.needsPermission = false
        updates.value = DownloadProgress(0, release.apkSize)
        download = scope.launch {
            try {
                val file = downloadUpdateApk(c.applicationContext, h, release) { updates.value = it }
                state.ready = file
                if (owner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
                    install(file)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                ensureActive()
                state.error = (e as? UpdateFailure)?.message ?: "下载失败，请检查网络和存储空间后重试"
            } finally {
                download = null
            }
        }
    }

    Bento(mod = Modifier.bringIntoViewRequester(request)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("应用内升级", Modifier.weight(1f), fontWeight = FontWeight.Bold)
            val tint = if (info?.hasUpdate == true) p.accent else if (info != null) p.good else p.sub
            Surface(shape = CircleShape, color = tint.copy(alpha = .11f)) {
                Text(
                    when {
                        state.checking -> "检查中…"
                        info == null -> "待检查"
                        info.hasUpdate -> "新版本 v${info.latestVersion}"
                        else -> "已是最新版"
                    },
                    Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                    color = tint, fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
                )
            }
        }
        Hint("Undef v${BuildConfig.VERSION_NAME}")
        if (info != null && info.notes.isNotBlank()) {
            HorizontalDivider(color = p.line)
            Text("更新日志", fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
            Text(
                info.notes, Modifier.heightIn(max = 144.dp).verticalScroll(rememberScrollState()),
                fontSize = 14.sp, lineHeight = 21.sp,
            )
        }
        if (download != null) {
            DownloadStatus(progress) { download?.cancel() }
        } else if (info != null && compareSemver(info.latestVersion, info.currentVersion) >= 0) {
            when {
                ready != null -> {
                    Text("安装包已就绪", color = p.good)
                    if (state.needsPermission) {
                        Text("请在系统设置中允许 Undef 安装应用后，返回点击「立即安装」", color = p.warn)
                    }
                    Button({ install(ready) }, Modifier.fillMaxWidth(), enabled = !state.checking) {
                        Text("立即安装 v${info.latestVersion}")
                    }
                }
                info.apkUrl.isBlank() && info.hubProxyPath.isBlank() -> Hint("此版本暂未提供正式安装包")
                info.expectedSha256.isBlank() -> Hint("发布信息缺少有效的 SHA-256，暂时无法安全安装")
                else -> {
                    if (info.apkSize > 0) Hint("正式版 · ${mb(info.apkSize)} MB · SHA-256 校验")
                    Button({ startDownload(info) }, Modifier.fillMaxWidth(), enabled = !state.checking) {
                        Text("下载并安装更新")
                    }
                }
            }
        }
        if (state.error.isNotBlank()) Text(state.error, color = p.bad, fontSize = 14.sp)
        OutlinedButton(
            onClick = { scope.launch { state.check(force = true) } },
            modifier = Modifier.fillMaxWidth(),
            enabled = download == null && !state.checking,
        ) { Text("检查更新") }
        TextButton({
            runCatching {
                c.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(info?.releaseUrl ?: releases)))
            }.onFailure { c.tip("未找到可用的浏览器") }
        }) { Text("在浏览器打开发布页", color = p.sub, fontSize = 13.sp) }
    }
}

fun clearSessionData() {
    runCatching {
        android.webkit.CookieManager.getInstance().removeAllCookies(null)
        android.webkit.WebStorage.getInstance().deleteAllData()
    }
}
