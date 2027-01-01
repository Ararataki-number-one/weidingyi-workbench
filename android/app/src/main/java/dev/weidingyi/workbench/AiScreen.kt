package dev.weidingyi.workbench

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.speech.RecognizerIntent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import java.time.Instant

private enum class Group(val title: String) {
    Running("运行中"), Done("待查看"), History("最近会话")
}

private enum class InboxFilter(val label: String) {
    All("全部"), Active("运行中"), Done("待查看"), Codex("Codex"), Ag("Antigravity")
}

private fun Context.markRead(key: String) {
    val pref = getSharedPreferences("read_tasks", Context.MODE_PRIVATE)
    val ids = pref.getStringSet("ids", emptySet()).orEmpty()
    if (key !in ids) pref.edit().putStringSet("ids", ids + key).apply()
}

private fun shortDir(cwd: String): String =
    cwd.trim().trimEnd('/', '\\').substringAfterLast('\\').substringAfterLast('/')

private fun shortRelative(iso: String): String =
    runCatching {
        val diffSec = ((System.currentTimeMillis() - Instant.parse(iso).toEpochMilli()) / 1000L).coerceAtLeast(0L)
        when {
            diffSec < 60L -> "刚刚"
            diffSec < 3600L -> "${diffSec / 60}m"
            diffSec < 86400L -> "${diffSec / 3600}h"
            else -> "${diffSec / 86400}d"
        }
    }.getOrDefault("")

@Composable
fun SessionRow(item: Obj) {
    val n = nav
    FleetRow(item, if (item.running()) Group.Running else Group.History) { n.open(item.chat()) }
}

@Composable
private fun FleetRow(item: Obj, group: Group, click: () -> Unit) {
    val running = group == Group.Running
    val done = group == Group.Done
    val isAg = item.s("provider") == "antigravity"
    val age = remember(item.s("updatedAt")) { shortRelative(item.s("updatedAt")) }
    val dir = remember(item.s("cwd")) { shortDir(item.s("cwd")) }
    val badgeTint = if (isAg) p.purple else p.accent
    val subText = buildString {
        if (dir.isNotBlank()) append(dir)
        val preview = item.s("preview").trim()
        if (preview.isNotBlank()) {
            if (isNotEmpty()) append(" · ")
            append(preview)
        } else if (isEmpty()) {
            append(if (isAg) "Antigravity" else "Codex")
        }
    }

    Column(Modifier.fillMaxWidth().clickable(onClick = click)) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                Modifier.size(34.dp).clip(RoundedCornerShape(9.dp))
                    .background(badgeTint.copy(alpha = .14f)),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    if (isAg) "A" else "C",
                    color = badgeTint,
                    fontWeight = FontWeight.Bold,
                    fontSize = 14.sp,
                )
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        item.s("title").ifBlank { "未命名对话" },
                        Modifier.weight(1f, fill = false),
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 15.sp,
                        lineHeight = 20.sp,
                        color = p.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (item.s("pinned") == "true") {
                        Icon(painterResource(R.drawable.ic_pin), "置顶", Modifier.size(12.dp), tint = p.sub)
                    }
                }
                Text(
                    subText,
                    color = p.sub,
                    fontSize = 13.sp,
                    lineHeight = 18.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                if (running) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        CircularProgressIndicator(Modifier.size(13.dp), color = p.good, strokeWidth = 2.dp)
                        Text("运行中", color = p.good, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
                    }
                } else if (done) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        Dot(p.accent)
                        Text("待查看", color = p.accent, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
                    }
                } else if (age.isNotEmpty()) {
                    Text(age, color = p.sub, fontSize = 12.sp)
                }
            }
        }
        HorizontalDivider(Modifier.padding(start = 62.dp), thickness = .6.dp, color = p.line)
    }
}

@Composable
fun AiScreen(setMode: (ThemeMode) -> Unit) {
    val n = nav
    val c = LocalContext.current
    val theme = p
    var revision by remember { mutableIntStateOf(0) }
    var activeFilter by remember { mutableStateOf(InboxFilter.All) }
    watchEvents {
        if ((it.name == "ai_job_update" && it.data.jobData().finished()) || it.name == "ai_session_event") {
            revision++
        }
    }
    val sessions = remote("ai/sessions?provider=all&q=&limit=60", revision, 15000)
    val jobs = remote("ai/jobs", revision, 8000)
    val rows = remember(sessions, jobs) {
        mergeSessions(sessions.rows("sessions"), jobs.rows("jobs").ifEmpty { jobs.rows("items") })
    }
    val pref = remember { c.getSharedPreferences("read_tasks", Context.MODE_PRIVATE) }
    val pending = remember { pref.getStringSet("pending", emptySet()).orEmpty().toMutableSet() }
    LaunchedEffect(rows) {
        rows.forEach { row ->
            val key = row.sessionKey()
            when {
                row.s("jobId").isNotBlank() -> pending.remove(key)
                row.running() -> pending.add(key)
            }
        }
        pref.edit().putStringSet("pending", pending.toSet()).apply()
    }
    val groups = remember(rows) {
        val read = pref.getStringSet("ids", emptySet()).orEmpty()
        rows.groupBy {
            when {
                it.running() -> Group.Running
                (it.successful() || it.s("answered") == "true" || it.s("unread") == "true" ||
                    (it.s("jobId").isBlank() && it.sessionKey() in pending && !it.finished())) &&
                    it.readKey() !in read -> Group.Done
                else -> Group.History
            }
        }
    }
    val runningCount = groups[Group.Running].orEmpty().size
    val unread = groups[Group.Done].orEmpty().size

    LazyColumn(
        Modifier.fillMaxSize().background(p.canvas),
        contentPadding = PaddingValues(bottom = 96.dp),
    ) {
        item {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Column(Modifier.weight(1f)) {
                    LargeTitle("工作台")
                    Hint(
                        buildString {
                            append(if (runningCount > 0) "$runningCount 个运行中" else "全部空闲")
                            if (unread > 0) append(" · $unread 条待查看")
                        }
                    )
                }
                GlassButton(R.drawable.ic_moon, "切换主题") {
                    setMode(
                        when (theme) {
                            dark -> ThemeMode.defaultLight
                            light -> ThemeMode.warmStudio
                            else -> ThemeMode.obsidianDark
                        }
                    )
                }
                Surface(
                    shape = CircleShape,
                    color = p.brandSolid,
                ) {
                    IconButton({ n.open(Chat(unread = unread)) }, Modifier.size(40.dp)) {
                        Icon(Icons.Default.Add, "新建任务", Modifier.size(22.dp), tint = Color.White)
                    }
                }
            }
            Row(
                Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(7.dp),
            ) {
                InboxFilter.entries.forEach { f ->
                    val selected = f == activeFilter
                    val badgeNum = when (f) {
                        InboxFilter.Active -> runningCount
                        InboxFilter.Done -> unread
                        else -> 0
                    }
                    Surface(
                        shape = CircleShape,
                        color = if (selected) p.accent.copy(alpha = .16f) else p.raised,
                        border = BorderStroke(.75.dp, if (selected) p.accent.copy(alpha = .45f) else p.line),
                        modifier = Modifier.clip(CircleShape).clickable { activeFilter = f },
                    ) {
                        Text(
                            if (badgeNum > 0) "${f.label} $badgeNum" else f.label,
                            Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                            color = if (selected) p.accent else p.sub,
                            fontSize = 12.5.sp,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                        )
                    }
                }
            }
            Spacer(Modifier.height(6.dp))
            HorizontalDivider(thickness = .75.dp, color = p.line)
        }

        Group.entries.forEach { group ->
            val groupRows = groups[group].orEmpty().filter { row ->
                when (activeFilter) {
                    InboxFilter.All -> true
                    InboxFilter.Active -> group == Group.Running
                    InboxFilter.Done -> group == Group.Done
                    InboxFilter.Codex -> row.s("provider") != "antigravity"
                    InboxFilter.Ag -> row.s("provider") == "antigravity"
                }
            }
            if (groupRows.isNotEmpty()) {
                item {
                    Row(
                        Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            group.title,
                            color = if (group == Group.Running) p.good else if (group == Group.Done) p.accent else p.sub,
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(groupRows.size.toString(), fontSize = 12.sp, color = p.sub)
                    }
                }
                items(groupRows) { row ->
                    FleetRow(row, group) {
                        if (group == Group.Done) {
                            c.markRead(row.readKey())
                            pending.remove(row.sessionKey())
                            pref.edit().putStringSet("pending", pending.toSet()).apply()
                        }
                        val chat = row.chat()
                        n.open(chat.copy(job = row.s("jobId", chat.job), unread = unread))
                    }
                }
            }
        }
    }
}

@Composable
fun Fold(title: String, body: String) {
    if (body.isBlank() || body == "[]" || body == "null") return
    var expanded by remember(body) { mutableStateOf(false) }
    Column(
        Modifier.fillMaxWidth().padding(vertical = 3.dp)
            .border(.75.dp, p.line, RoundedCornerShape(8.dp))
            .background(p.card, RoundedCornerShape(8.dp))
            .clickable { expanded = !expanded }
            .padding(horizontal = 10.dp, vertical = 7.dp)
    ) {
        Text(
            (if (expanded) "▾  " else "▸  ") + title,
            color = p.sub,
            fontSize = 12.5.sp,
            fontWeight = FontWeight.Medium,
        )
        if (expanded) {
            Spacer(Modifier.height(6.dp))
            SelectionContainer {
                Text(body, color = p.sub, fontSize = 12.5.sp, lineHeight = 18.sp, fontFamily = FontFamily.Monospace)
            }
        }
    }
}

@Composable
fun SessionDetailScreen(chat: Chat) {
    val h = hub
    val n = nav
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    var text by remember { mutableStateOf(chat.prompt) }
    var provider by remember { mutableStateOf(chat.provider) }
    var selectedModel by remember { mutableStateOf("") }
    var cwd by remember { mutableStateOf(chat.cwd) }
    var id by remember { mutableStateOf(chat.id) }
    var mode by remember { mutableStateOf("queue") }
    var auto by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var job by remember { mutableStateOf(chat.job) }
    var live by remember { mutableStateOf(obj()) }
    var logs by remember { mutableStateOf("") }
    var refresh by remember { mutableIntStateOf(0) }
    var menu by remember { mutableStateOf(false) }
    var tools by remember { mutableStateOf(false) }
    var cancelling by remember(job) { mutableStateOf(false) }
    var waitingForJob by remember { mutableStateOf(chat.job.isNotBlank()) }
    var sent by remember { mutableStateOf("") }
    val speech = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            val words = result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()
            if (!words.isNullOrBlank()) text += words
        }
    }
    val list = rememberLazyListState()
    fun update(data: Obj) {
        waitingForJob = false
        live = data
        val target = data.s("conversationId").ifBlank { data.s("sessionId") }
        if (target.isNotBlank()) id = target
        if (data.finished() && job.isNotEmpty()) c.markRead(job)
        val chunk = data.s("delta", data.s("log"))
        logs = data.s("output", data.s("stdout", data.s("logs", logs + chunk))).takeLast(24000)
        if (data.finished()) refresh++
    }
    watchEvents { event ->
        if (event.name == "ai_session_event") {
            val sid = event.data.s("sessionId")
            if (sid.isNotBlank() && sid == id && event.data.s("provider", provider) == provider) {
                refresh++
            }
            return@watchEvents
        }
        val data = event.data.jobData()
        if (event.name == "ai_job_update" && data.jobId().isNotEmpty()) {
            val sameSession =
                id.isNotBlank() &&
                    data.s("sessionId", data.s("conversationId")) == id &&
                    data.s("provider", provider) == provider
            if (sameSession && (job.isEmpty() || (live.finished() && !data.finished() && data.jobId() != job))) {
                job = data.jobId()
                logs = ""
            }
            if (data.jobId() == job) update(data)
        }
    }
    fun stop() {
        if (cancelling || job.isBlank()) return
        val target = job
        cancelling = true
        c.launchTask(scope) {
            try {
                val result = h.api("ai/jobs/${enc(target)}/cancel", obj()).jobData()
                if (target == job && result.finished()) update(Obj(live + result))
                else c.tip("已请求中止")
            } finally { cancelling = false }
        }
    }

    fun submit() {
        if (busy || text.isBlank()) return
        val prompt = text
        busy = true
        c.launchTask(scope) {
            try {
                val reply = h.api("ai/send", obj(
                    "provider" to provider,
                    "sessionId" to id.ifBlank { null },
                    "conversationId" to id.takeIf { it.isNotBlank() && provider == "antigravity" },
                    "model" to selectedModel.takeIf { it.isNotBlank() && provider == "antigravity" },
                    "cwd" to cwd.ifBlank { null },
                    "prompt" to prompt,
                    "mode" to mode.takeIf { provider == "codex" },
                    "approvalMode" to if (auto) "auto" else "safe",
                ))
                if (reply.s("status") == "not_configured") {
                    c.tip(reply.s("message", "当前 AI 服务未连接"))
                    return@launchTask
                }
                val nextJob = reply.s("jobId", reply.o("job").jobId())
                if (nextJob.isBlank() || job != nextJob || !live.finished()) {
                    job = nextJob
                    logs = ""
                    update(Obj(reply + reply.jobData()))
                }
                if (job.isNotEmpty() || reply.s("conversationId").isNotBlank()) {
                    sent = prompt
                    if (text == prompt) text = ""
                    tools = false
                }
                refresh++
            } finally { busy = false }
        }
    }

    val modelsResp = remote("ai/models", optional = true)
    val agModels = remember(modelsResp) {
        modelsResp.rows("antigravity")
            .map { it.s("id") to it.s("label").ifBlank { it.s("id") } }
            .ifEmpty {
                listOf(
                    "" to "默认模型",
                    "gemini-4-neon-high" to "Gemini Neon (High)",
                    "gemini-4-carbon-high" to "Gemini Carbon (High)",
                    "gemini-4-hydrogen-high" to "Gemini Hydrogen (High)",
                    "claude-opus-5-5-medium" to "Claude Opus 5.5",
                    "gemini-pro-orchestrator-neon" to "Orchestrator",
                )
            }
    }

    Column(Modifier.fillMaxSize().background(p.chat)) {
        val detail = remote(if (id.isEmpty()) "" else "ai/sessions/${enc(provider)}/${enc(id)}", refresh)
        val metadata = detail.o("session").ifEmptyObj { detail }
        val activeJobs = remote(if (id.isNotBlank() && job.isBlank() && metadata.running()) "ai/jobs" else "")
        LaunchedEffect(activeJobs, id) {
            if (job.isBlank()) activeJobs.rows("jobs").firstOrNull {
                it.s("provider") == provider && it.s("sessionId", it.s("conversationId")) == id && !it.finished()
            }?.let {
                job = it.jobId()
                update(it)
            }
        }
        val messages = detail.rows("messages").ifEmpty { detail.rows("items") }
        val running = job.isNotBlank() && !live.finished() && !waitingForJob
        val snapshot = remote(if (job.isBlank() || live.finished()) "" else "ai/jobs/${enc(job)}", job, 3000)
        LaunchedEffect(snapshot) {
            if (snapshot.isNotEmpty() && !live.finished()) update(snapshot.jobData())
        }
        val dir = remember(cwd, metadata.s("cwd")) { shortDir(cwd.ifBlank { metadata.s("cwd") }) }
        val subtitle = when {
            waitingForJob -> "同步任务…"
            running || (job.isBlank() && metadata.running()) -> "正在运行"
            live.successful() -> "已完成"
            live.finished() -> "已停止"
            else -> listOf(if (provider == "codex") "Codex" else "Antigravity", dir)
                .filter { it.isNotBlank() }.joinToString(" · ")
        }

        // Orca / T3 Code Mobile Clean 1-Row Native Header
        Row(
            Modifier.fillMaxWidth().height(54.dp).padding(horizontal = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(
                Modifier.clip(CircleShape).clickable { n.back() }.height(44.dp).padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Icon(painterResource(R.drawable.ic_back), "返回", Modifier.size(20.dp), tint = p.ink)
                if (chat.unread > 0) {
                    Text(
                        chat.unread.toString(),
                        Modifier.background(p.raised, CircleShape).padding(horizontal = 6.dp, vertical = 1.dp),
                        fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold, color = p.ink,
                    )
                }
            }
            Column(
                Modifier.weight(1f).clickable { menu = true }.padding(horizontal = 4.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    metadata.s("title", chat.title).ifBlank { "新任务" },
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    fontSize = 15.sp,
                    lineHeight = 19.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = p.ink,
                )
                Text(
                    subtitle,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    fontSize = 11.5.sp,
                    lineHeight = 15.sp,
                    color = if (running || live.successful()) p.good else p.sub,
                )
            }
            IconButton({ n.chat = null; n.tab = 1 }, Modifier.size(40.dp)) {
                Icon(painterResource(R.drawable.ic_screen), "远程控屏", Modifier.size(19.dp), tint = p.sub)
            }
            Box {
                IconButton({ menu = true }, Modifier.size(40.dp)) {
                    Icon(Icons.Default.MoreVert, "更多", Modifier.size(20.dp).rotate(90f), tint = p.sub)
                }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    if (provider == "antigravity" && id.isNotBlank()) {
                        listOf("pinned" to "置顶", "starred" to "星标").forEach { (flag, label) ->
                            val selected = metadata.s(flag, detail.s(flag)) == "true"
                            DropdownMenuItem(
                                text = { Text(if (selected) "取消$label" else label) },
                                enabled = detail.isNotEmpty(),
                                onClick = {
                                    menu = false
                                    c.launchTask(scope) {
                                        h.api("ai/sessions/antigravity/${enc(id)}", obj(flag to !selected), "PATCH")
                                        refresh++
                                    }
                                },
                            )
                        }
                    }
                    DropdownMenuItem(text = { Text("目录与模板") }, onClick = { menu = false; tools = !tools })
                    DropdownMenuItem(text = { Text("新建任务") }, onClick = {
                        menu = false
                        n.open(Chat(provider, cwd = cwd))
                    })
                }
            }
        }
        HorizontalDivider(thickness = .75.dp, color = p.line)

        if (id.isEmpty() && job.isEmpty()) {
            Column(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Segments(listOf("Codex", "Antigravity"), providers.indexOf(provider)) {
                    if (!busy) provider = providers[it]
                }
                if (provider == "antigravity") {
                    Row(
                        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        agModels.take(8).forEach { (modelId, label) ->
                            val active = selectedModel == modelId
                            Surface(
                                shape = CircleShape,
                                color = if (active) p.purple.copy(alpha = .16f) else p.raised,
                                border = BorderStroke(.75.dp, if (active) p.purple.copy(alpha = .5f) else p.line),
                                modifier = Modifier.clip(CircleShape).clickable { selectedModel = modelId },
                            ) {
                                Text(
                                    label,
                                    Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                                    color = if (active) p.purple else p.sub,
                                    fontSize = 12.sp,
                                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                }
            }
        }

        val lastPrompt = live.s("prompt").ifBlank { sent }
        val showPrompt = lastPrompt.isNotBlank() &&
            messages.lastOrNull { it.s("role") == "user" }?.s("content") != lastPrompt
        val error = live.s("error").ifBlank { live.s("stderr") }
        val info = live.s("message")
        val showOutput = logs.isNotBlank() || error.isNotBlank() || info.isNotBlank()
        val count = messages.size + (if (showPrompt) 1 else 0) + (if (showOutput) 1 else 0)
        LaunchedEffect(count, job) { if (count > 0) list.scrollToItem(count - 1) }

        LazyColumn(
            Modifier.weight(1f).fillMaxWidth(),
            state = list,
            verticalArrangement = Arrangement.spacedBy(14.dp),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
        ) {
            items(messages) { m -> StreamMessage(m, provider) }
            if (showPrompt) item { StreamMessage(obj("role" to "user", "content" to lastPrompt), provider) }
            if (showOutput) item {
                Column(
                    Modifier.fillMaxWidth()
                        .border(.75.dp, p.line, RoundedCornerShape(12.dp))
                        .background(p.card, RoundedCornerShape(12.dp))
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (logs.isNotBlank()) SelectionContainer { MarkdownText(logs) }
                    if (error.isNotBlank()) SelectionContainer { Text(error.takeLast(24000), color = p.bad, fontSize = 13.sp) }
                    if (info.isNotBlank()) Hint(info)
                }
            }
        }

        // Collapsible Tools / Directory Picker Drawer
        if (tools) {
            HorizontalDivider(thickness = .75.dp, color = p.line)
            Column(
                Modifier.fillMaxWidth().background(p.card)
                    .heightIn(max = 210.dp).verticalScroll(rememberScrollState())
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val folders = remote("deskbox/boxes")
                Field("工作目录（可选）", cwd) { cwd = it }
                Strip {
                    folders.rows("boxes").ifEmpty { folders.rows("items") }.forEach { box ->
                        val path = box.s("path").ifBlank { box.s("rootPath").ifBlank { box.s("root") } }
                        if (path.isNotBlank()) FilterChip(cwd == path, {
                            cwd = if (cwd == path) "" else path
                        }, { Text(box.s("name", box.s("title", path))) })
                    }
                }
                Strip {
                    if (provider == "codex") listOf("queue", "exec").forEach {
                        FilterChip(mode == it, { mode = it }, { Text(it) })
                    }
                    FilterChip(auto, { auto = !auto }, { Text(if (auto) "全自动托管" else "安全审批") })
                }
                if (provider == "antigravity") {
                    Row(
                        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        agModels.take(10).forEach { (modelId, label) ->
                            FilterChip(
                                selected = selectedModel == modelId,
                                onClick = { selectedModel = modelId },
                                label = { Text(label, maxLines = 1) },
                            )
                        }
                    }
                }
                Strip {
                    listOf("继续", "汇报当前进度", "跑测试并总结", "清理并提交变更").forEach { prompt ->
                        SuggestionChip({ text = prompt }, { Text(prompt) }, shape = CircleShape)
                    }
                }
            }
        }

        // T3 Code Mobile-inspired Running Status + One-Tap Stop Strip
        if (running) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)
                    .background(p.card, RoundedCornerShape(12.dp))
                    .border(.75.dp, p.good.copy(alpha = .45f), RoundedCornerShape(12.dp))
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                CircularProgressIndicator(Modifier.size(14.dp), color = p.good, strokeWidth = 2.dp)
                Text(
                    logs.takeLast(240).trim().substringAfterLast('\n').ifBlank {
                        lastPrompt.ifBlank { "正在执行…" }
                    },
                    Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    fontSize = 12.5.sp,
                    color = p.ink,
                    fontFamily = FontFamily.Monospace,
                )
                Text(
                    "停止",
                    Modifier.clip(RoundedCornerShape(8.dp)).background(p.bad.copy(alpha = .16f))
                        .clickable(enabled = !cancelling) { stop() }
                        .padding(horizontal = 11.dp, vertical = 5.dp),
                    color = p.bad,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }

        // One-Thumb Quick-Prompt Strip when idle & empty
        if (!running && !busy && text.isEmpty() && !tools) {
            Row(
                Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())
                    .padding(horizontal = 12.dp, vertical = 5.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                listOf("继续", "汇报当前进度", "跑测试并总结", "总结刚才的改动").forEach { quickPrompt ->
                    Surface(
                        shape = CircleShape,
                        color = p.raised,
                        border = BorderStroke(.75.dp, p.line),
                        modifier = Modifier.clip(CircleShape).clickable { text = quickPrompt },
                    ) {
                        Text(
                            quickPrompt,
                            Modifier.padding(horizontal = 11.dp, vertical = 5.dp),
                            color = p.sub,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                }
            }
        }

        // Orca Mobile Thumb-Reachable Bottom Pill Composer
        HorizontalDivider(thickness = .75.dp, color = p.line)
        Row(
            Modifier.fillMaxWidth().background(p.chat).padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                Modifier.weight(1f)
                    .clip(RoundedCornerShape(22.dp))
                    .background(p.card)
                    .border(.75.dp, p.lineStrong, RoundedCornerShape(22.dp))
                    .padding(horizontal = 6.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton({ tools = !tools }, Modifier.size(38.dp)) {
                    Icon(Icons.Default.Add, "目录与工具", Modifier.size(20.dp).rotate(if (tools) 45f else 0f), tint = p.sub)
                }
                BasicTextField(
                    text,
                    { text = it },
                    Modifier.weight(1f).padding(vertical = 8.dp, horizontal = 4.dp),
                    textStyle = TextStyle(color = p.ink, fontSize = 15.5.sp, lineHeight = 21.sp),
                    maxLines = 4,
                    cursorBrush = SolidColor(p.accent),
                    decorationBox = { field ->
                        Box {
                            if (text.isEmpty()) Text(
                                "给 " + (if (provider == "codex") "Codex" else "Antigravity") + " 发消息…",
                                color = p.sub,
                                maxLines = 1,
                                fontSize = 15.sp,
                            )
                            field()
                        }
                    },
                )
                IconButton({
                    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    runCatching { speech.launch(intent) }.onFailure { c.tip("系统语音识别不可用") }
                }, Modifier.size(36.dp)) {
                    Icon(painterResource(R.drawable.ic_mic), "语音输入", Modifier.size(18.dp), tint = p.sub)
                }
                val canAct = if (running) !cancelling else !waitingForJob && !busy && text.isNotBlank()
                Box(
                    Modifier.padding(start = 2.dp, end = 2.dp).size(36.dp).clip(CircleShape)
                        .background(
                            when {
                                running -> p.bad.copy(alpha = .18f)
                                canAct -> p.brandSolid
                                else -> p.raised
                            }
                        )
                        .clickable(enabled = canAct, onClickLabel = if (running) "停止" else "发送") {
                            if (running) stop() else submit()
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    if (running) Box(Modifier.size(11.dp).background(p.bad, RoundedCornerShape(2.dp)))
                    else Icon(
                        painterResource(R.drawable.ic_up),
                        "发送",
                        Modifier.size(20.dp),
                        tint = if (canAct) Color.White else p.sub,
                    )
                }
            }
        }
    }
}

@Composable
private fun StreamMessage(message: Obj, provider: String) {
    val user = message.s("role") == "user"
    if (user) {
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
            Column(
                Modifier.fillMaxWidth(.82f).wrapContentWidth(Alignment.End)
                    .clip(RoundedCornerShape(16.dp, 16.dp, 4.dp, 16.dp))
                    .background(p.userBubble)
                    .border(.75.dp, p.line, RoundedCornerShape(16.dp, 16.dp, 4.dp, 16.dp))
                    .padding(horizontal = 13.dp, vertical = 9.dp)
            ) {
                SelectionContainer {
                    CompositionLocalProvider(LocalContentColor provides p.ink) {
                        MarkdownText(message.s("content"))
                    }
                }
            }
        }
    } else {
        // Orca & T3 Code Mobile: Borderless full-width assistant prose directly on canvas!
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Text(
                if (provider == "antigravity") "Antigravity" else "Codex",
                color = p.sub,
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
            )
            Fold("思考过程", message.s("thinking"))
            Fold("工具调用", message["toolCalls"]?.toString().orEmpty())
            SelectionContainer {
                CompositionLocalProvider(
                    LocalContentColor provides if (message.s("role") == "error") p.bad else p.ink
                ) {
                    MarkdownText(message.s("content"))
                }
            }
        }
    }
}
