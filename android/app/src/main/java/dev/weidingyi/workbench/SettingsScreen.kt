package dev.weidingyi.workbench

import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.*
import androidx.compose.ui.unit.*
import kotlinx.coroutines.*
import okhttp3.*

private const val releases =
    "https://github.com/Ararataki-number-one/weidingyi-workbench/releases/latest"

private suspend fun latest() =
    withContext(Dispatchers.IO) {
        val url =
            "https://api.github.com/repos/Ararataki-number-one/weidingyi-workbench/releases/latest"
        OkHttpClient().newCall(Request.Builder().url(url).build()).execute().use {
            if (!it.isSuccessful) throw HttpFailure(it.code)
            parse(it.body!!.string()).s("tag_name")
        }
    }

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
    var release by remember { mutableStateOf("") }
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
                shape = RoundedCornerShape(22.dp),
                border =
                    BorderStroke(
                        if (item == mode) 2.dp else .75.dp,
                        if (item == mode) swatch.accent else swatch.line,
                    ),
            ) {
                Row(
                    Modifier.padding(18.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(item.title, Modifier.weight(1f), color = swatch.ink)
                    listOf(swatch.raised, swatch.accent, swatch.good, swatch.warn).forEach {
                        Box(Modifier.size(18.dp).background(it, CircleShape))
                    }
                }
            }
        }
        Bento {
            Text("未定义  v${BuildConfig.VERSION_NAME}")
            Button({ c.launchTask(scope) { release = latest() } }) { Text("检查 GitHub 更新") }
            if (release != "")
                TextButton({ c.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(releases))) }) {
                    Text(
                        if (release.removePrefix("v") == BuildConfig.VERSION_NAME) "当前已是最新版"
                        else "最新版本 $release · 查看发布页"
                    )
                }
        }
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

fun clearSessionData() {
    runCatching {
        android.webkit.CookieManager.getInstance().removeAllCookies(null)
        android.webkit.WebStorage.getInstance().deleteAllData()
    }
}
