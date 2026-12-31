package dev.weidingyi.workbench

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.unit.*
import androidx.lifecycle.*
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

@Composable
fun watchEvents(block: (Event) -> Unit) {
    val h = hub
    val owner = LocalLifecycleOwner.current
    val latest by rememberUpdatedState(block)
    LaunchedEffect(h, owner) {
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            h.events.collect { latest(it) }
        }
    }
}

@Composable
fun OverviewScreen() {
    val n = nav
    val h = hub
    val address by h.active.collectAsState()
    val online by h.online.collectAsState()
    var metrics by remember { mutableStateOf(obj()) }
    var revision by remember { mutableIntStateOf(0) }
    watchEvents {
        when (it.name) {
            "metrics" -> metrics = it.data
            "island_update",
            "state_update",
            "clipboard_update" -> revision++
            "ai_job_update" -> if (it.data.jobData().finished()) revision++
        }
    }
    Page {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Heading("未定义")
            Spacer(Modifier.weight(1f))
            StatusPill(
                if (!online) "连接中" else if (address == h.config.lan) "局域网直连" else "HTTPS 隧道",
                online,
            )
            IconButton({ n.search = true }) { Icon(Icons.Default.Search, "全局搜索") }
        }
        val state = remote("overview", revision, interval = 10000)
        val ai = state.o("ai")
        val stats = if (metrics.containsKey("cpu")) metrics else state
        val cpu = stats.o("cpu").number("percent").toInt()
        val ram = stats.o("memory").number("percent").toInt()
        val network = stats.o("network")
        val jobs = ai.count("runningJobs")
        val active = ai.count("active")
        val todos = state.count("todos")
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            MetricTile(
                "活跃会话",
                Icons.Default.Email,
                "$active",
                active.toFloat() / maxOf(1, ai.count("codex") + ai.count("antigravity")),
                "$jobs 个任务运行中",
                p.accent,
            )
            MetricTile(
                "CPU 负载",
                Icons.Default.Build,
                "$cpu%",
                cpu / 100f,
                "↓ ${network.number("rxBps").toLong()/1024} KB/s",
                p.good,
            )
        }
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            MetricTile(
                "内存占用",
                Icons.AutoMirrored.Filled.List,
                "$ram%",
                ram / 100f,
                "↑ ${network.number("txBps").toLong()/1024} KB/s",
                p.warn,
            )
            MetricTile(
                "桌面盒子",
                Icons.Default.CheckCircle,
                state.s("deskboxCount", "0"),
                state.rows("todos").count { it.s("done") == "true" }.toFloat() / maxOf(1, todos),
                "$todos 项待办",
                p.accent,
            )
        }
        Bento(click = { n.tab = 2 }) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Default.PlayArrow, null, tint = p.accent)
                Text("  触屏控屏", fontWeight = FontWeight.Bold)
                Spacer(Modifier.weight(1f))
                Text("进入桌面 →", color = p.accent)
            }
            Hint("查看电脑画面、发送文字与快捷键")
        }
        Heading("近期 AI 会话")
        val sessions =
            remote("ai/sessions?provider=all&q=&limit=60", revision, interval = 20000)
                .rows("sessions")
        sessions.ifEmpty { ai.rows("preview") }.take(5).forEach { SessionRow(it) }
    }
}

@Composable
fun SearchScreen() {
    val n = nav
    var query by remember { mutableStateOf("") }
    var term by remember { mutableStateOf("") }
    LaunchedEffect(query) {
        delay(300)
        term = query.trim()
    }
    Page {
        TextButton({ n.back() }) { Text("← 总览") }
        Field("搜索会话、文件、便签、待办", query) { query = it }
        if (term.isNotEmpty()) {
            val result = remote("search?q=${enc(term)}")
            val rows =
                listOf("results", "items", "sessions", "files", "notes", "todos").flatMap {
                    result.rows(it)
                }
            if (result.isNotEmpty() && rows.isEmpty()) Hint("没有匹配项")
            rows.forEach { item ->
                if (item.s("provider") in providers) SessionRow(item)
                else
                    Bento {
                        Hint(item.s("type", item.s("kind", "结果")))
                        Text(item.s("title", item.s("name", item.s("text"))))
                        Hint(item.s("snippet", item.s("path", item.s("content"))))
                    }
            }
        }
    }
}
