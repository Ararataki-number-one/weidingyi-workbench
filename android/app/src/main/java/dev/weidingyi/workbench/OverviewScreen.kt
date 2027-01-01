package dev.weidingyi.workbench

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextOverflow
import java.util.Locale
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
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
            "state_update",
            "clipboard_update",
            "ai_session_event" -> revision++
            "ai_job_update" -> if (it.data.jobData().finished()) revision++
        }
    }
    Page {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            LargeTitle("机房")
            Spacer(Modifier.weight(1f))
            IconButton({ n.search = true }, Modifier.size(40.dp)) {
                Icon(Icons.Default.Search, "全局搜索", tint = p.ink)
            }
            IconButton({ n.tab = 4 }, Modifier.size(40.dp)) {
                Icon(Icons.Default.Settings, "设置", tint = p.ink)
            }
        }
        h.updates.info?.takeIf { it.hasUpdate }?.let { update ->
            Bento(click = {
                n.focusUpgrade = true
                n.tab = 4
            }) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Dot(p.accent)
                    Text(
                        "发现新版本 v${update.latestVersion} · 点击进入应用内一键升级 ›",
                        color = p.accent, fontWeight = FontWeight.SemiBold, fontSize = 14.sp,
                    )
                }
            }
        }
        val state = remote("overview", revision, interval = 10000)
        val stats = if (metrics.containsKey("cpu")) metrics else state
        val usage = remote("ai/usage/7d", interval = 60000, optional = true)
        if ("todayTokens" in usage) UsageCard(usage)

        Row(verticalAlignment = Alignment.CenterVertically) {
            Heading("主机与存储")
            Spacer(Modifier.weight(1f))
            Hint(if (online) "1/1 台主机在线" else "连接中")
        }
        val mesh = remote("remote/sidecars", interval = 30000, optional = true)
            .rows("sidecars").firstOrNull { it.s("id").equals("meshcentral", true) }
            ?: state.o("meshcentral")
        val tunnel = state.o("tunnel")
        val network = stats.o("network")
        Bento(click = { n.tab = 1 }) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                HostImage()
                Column(Modifier.weight(1f)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                        Text(stats.s("hostname", "工作主机"), Modifier.weight(1f, fill = false),
                            fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Dot(if (online) p.good else p.sub)
                    }
                    val link = if (address == h.config.lan) "局域网直连" else "HTTPS 隧道"
                    val gb = stats.o("memory").number("total") / 1073741824
                    Hint(link + if (gb > 0) " · ${"%.1f".format(gb)} GB 内存" else "")
                }
                Text("›", fontSize = 25.sp, color = p.sub)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(18.dp)) {
                listOf("CPU" to "cpu", "RAM" to "memory").forEach { (title, key) ->
                    val value = stats.o(key).s("percent").toDoubleOrNull()?.toInt()
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(if (value != null) "$value%" else "—", fontSize = 23.sp, fontWeight = FontWeight.Bold)
                            Hint("  $title")
                        }
                        Bar((value ?: 0) / 100f, p.ink)
                    }
                }
            }
            stats.rows("disks").take(3).forEach { disk ->
                val used = disk.number("percent").toInt()
                Hint("${disk.s("name")}  ·  已使用 $used%")
                Bar(used / 100f, p.ink)
            }
            Hint("↓ ${network.number("rxBps").toLong()/1024} KB/s     ↑ ${network.number("txBps").toLong()/1024} KB/s")
            val route = when {
                tunnel.s("ready") == "true" -> "在线"
                tunnel.s("running") == "true" -> "连接中"
                else -> "未开启"
            }
            val sidecar = when {
                mesh.s("reachable") == "true" -> "在线"
                mesh.s("configured") == "true" -> "离线"
                else -> "未配置"
            }
            val agReady = state.o("antigravity").s("connected") == "true"
            Hint("隧道 $route   ·   MeshCentral $sidecar   ·   AG ${if (agReady) "在岗" else "只读"}")
            HorizontalDivider(color = p.line)
            Text("触屏控屏  ›", color = p.running, fontSize = 14.sp)
        }
        Heading("运维与台账")
        Bento(click = { n.tab = 2 }) {
            Text("桌面盒子  ${state.count("deskboxCount")}     待办  ${state.count("todos")}     便签  ${state.count("notes")}")
        }
        Heading("近期 AI 会话")
        val sessions = remote("ai/sessions?provider=all&q=&limit=60", revision, interval = 20000)
        sessions.rows("sessions").take(5).forEach { SessionRow(it) }
    }
}

@Composable
private fun UsageCard(usage: Obj) {
    val today = usage.number("todayTokens").toLong()
    val days = usage.rows("days").takeLast(7)
    val peak = days.maxOfOrNull { it.number("tokens") }?.coerceAtLeast(1.0) ?: 1.0
    Bento {
        Text("今日 Token 吞吐", color = p.sub, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            val amount = if (today < 10000) today.toString()
                else String.format(Locale.US, "%.1f", today / 10000.0).removeSuffix(".0")
            Text(amount, fontSize = 36.sp, lineHeight = 43.sp, fontWeight = FontWeight.Bold)
            Hint(if (today >= 10000) " 万 Token" else " Token")
            Spacer(Modifier.weight(1f))
            Column(horizontalAlignment = Alignment.End) {
                Text("$" + String.format(Locale.US, "%.2f", usage.number("estimatedUsd")),
                    fontWeight = FontWeight.SemiBold, fontSize = 18.sp)
                Hint("等效折算")
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            days.forEachIndexed { idx, day ->
                val ratio = (day.number("tokens") / peak).toFloat().coerceIn(0f, 1f)
                val isToday = idx == days.lastIndex
                Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                    Box(Modifier.height(50.dp), contentAlignment = Alignment.BottomCenter) {
                        Box(Modifier.width(16.dp).height((2 + 46 * ratio).dp)
                            .background(if (isToday) p.brandSolid else p.sub.copy(alpha = .35f), RoundedCornerShape(4.dp)))
                    }
                    Text(day.s("date").takeLast(5).replace('-', '/'), maxLines = 1,
                        fontSize = 11.sp, color = if (isToday) p.ink else p.sub)
                }
            }
        }
        HorizontalDivider(color = p.line)
        Hint("近 7 日  ·  ${usage.number("weekTokens").toLong()} Token")
    }
}

@Composable
private fun HostImage() {
    Box(Modifier.size(78.dp, 40.dp), contentAlignment = Alignment.BottomCenter) {
        Box(Modifier.size(65.dp, 7.dp).background(Color(0xFF343638), CircleShape))
        Row(Modifier.padding(bottom = 3.dp).size(78.dp, 36.dp)
            .background(Brush.horizontalGradient(listOf(Color(0xFF999C9F), Color(0xFFE6E7E8),
                Color(0xFFB5B8B9), Color(0xFFE8E9EA), Color(0xFF96999B))), RoundedCornerShape(3.dp))
            .padding(12.dp, 7.dp), verticalAlignment = Alignment.Bottom) {
            repeat(2) { Box(Modifier.padding(end = 4.dp).size(2.dp, 4.dp).background(Color.Black, CircleShape)) }
            Box(Modifier.size(10.dp, 2.dp).background(Color.DarkGray, CircleShape))
            Spacer(Modifier.weight(1f))
            Box(Modifier.size(2.dp).background(Color.White, CircleShape))
        }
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
        TextButton({ n.back() }) { Text("‹ 机房") }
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
