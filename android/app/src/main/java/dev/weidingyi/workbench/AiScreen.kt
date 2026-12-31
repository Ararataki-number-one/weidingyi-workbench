package dev.weidingyi.workbench

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.selection.SelectionContainer
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.speech.RecognizerIntent
import android.text.format.DateUtils
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import java.time.Instant
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.*
import androidx.compose.ui.unit.*
import kotlinx.coroutines.*

private enum class Group(val title: String) {
    Done("已运行完 · 待查看"), Running("正在运行"), History("历史会话")
}

private fun Context.markRead(key: String) {
    val pref = getSharedPreferences("read_tasks", Context.MODE_PRIVATE)
    val ids = pref.getStringSet("ids", emptySet()).orEmpty()
    if (key !in ids) pref.edit().putStringSet("ids", ids + key).apply()
}

@Composable
fun SessionRow(item: Obj) {
    val n = nav
    TaskCard(item, if (item.running()) Group.Running else Group.History) { n.open(item.chat()) }
}

@Composable
private fun TaskCard(item: Obj, group: Group, click: () -> Unit) {
    val running = group == Group.Running
    val done = group == Group.Done
    val age = remember(item.s("updatedAt")) {
        runCatching {
            DateUtils.getRelativeTimeSpanString(Instant.parse(item.s("updatedAt")).toEpochMilli(),
                System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS).toString()
        }.getOrDefault("")
    }
    Bento(click = click) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (done) Dot(p.good)
                    if (running) CircularProgressIndicator(Modifier.size(13.dp), color = p.running, strokeWidth = 2.dp)
                    Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                        Text(item.s("title").ifBlank { "未命名对话" }, Modifier.weight(1f, fill = false),
                            fontWeight = FontWeight.SemiBold, fontSize = 16.5.sp,
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (item.s("pinned") == "true")
                            Icon(painterResource(R.drawable.ic_pin), "置顶", Modifier.size(12.dp), tint = p.sub)
                    }
                    if (done || running) {
                        val total = item.count("stepTotal")
                        val step = if (total > 0) " ${item.count("stepDone")}/$total" else ""
                        Text(if (done) "✓ 已完成" else "运行中$step",
                            Modifier.background(if (done) p.good.copy(alpha = .15f) else p.blue, CircleShape)
                                .padding(horizontal = 9.dp, vertical = 3.dp),
                            color = if (done) p.good else Color.White, fontSize = 11.5.sp,
                            lineHeight = 14.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                    } else if (age.isNotEmpty()) Hint(age)
                }
                Text(item.s("preview").ifBlank { item.s("cwd").ifBlank { item.s("provider") } },
                    color = if (running) p.ink.copy(alpha = .8f) else p.sub, fontSize = 14.sp,
                    lineHeight = 19.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            Text("›", fontSize = 25.sp, color = p.sub.copy(alpha = .5f))
        }
    }
}

@Composable
fun AiScreen(setMode: (ThemeMode) -> Unit) {
    val n = nav
    val c = LocalContext.current
    val theme = p
    var revision by remember { mutableIntStateOf(0) }
    watchEvents { if (it.name == "ai_job_update" && it.data.jobData().finished()) revision++ }
    val sessions = remote("ai/sessions?provider=all&q=&limit=60", revision, 15000)
    val jobs = remote("ai/jobs", revision, 8000)
    val rows = remember(sessions, jobs) {
        mergeSessions(sessions.rows("sessions"), jobs.rows("jobs").ifEmpty { jobs.rows("items") })
    }
    // Some desktop-started sessions have no gateway job. Track observed running → idle transitions.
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
    val unread = groups[Group.Done].orEmpty().size
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp, 10.dp, 16.dp, 94.dp),
        verticalArrangement = Arrangement.spacedBy(9.dp)) {
        item {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                GlassButton(R.drawable.ic_moon, "切换主题") {
                    setMode(when (theme) {
                        light -> ThemeMode.obsidianDark
                        dark -> ThemeMode.warmStudio
                        else -> ThemeMode.defaultLight
                    })
                }
                GlassButton(R.drawable.ic_compose, "新建任务") { n.open(Chat(unread = unread)) }
            }
            Spacer(Modifier.height(11.dp))
            LargeTitle("工作台")
        }
        Group.entries.forEach { group ->
            val rows = groups[group].orEmpty()
            item {
                Row(Modifier.padding(start = 16.dp, top = 15.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                    if (group != Group.History) Dot(if (group == Group.Done) p.good else p.running)
                    Text(group.title, color = if (group == Group.History) p.sub else p.ink,
                        fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                    Text(rows.size.toString(), fontSize = 14.sp, color = p.sub)
                }
            }
            items(rows) { row ->
                TaskCard(row, group) {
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

@Composable
fun Fold(title: String, body: String) {
    if (body.isBlank() || body == "[]" || body == "null") return
    var expanded by remember(body) { mutableStateOf(false) }
    Text(title + (if (expanded) " ﹀" else " ›"), Modifier.clickable { expanded = !expanded }.padding(vertical = 4.dp),
        color = p.sub, fontSize = 12.sp, fontWeight = FontWeight.Medium)
    if (expanded) SelectionContainer { Text(body, color = p.sub, fontSize = 13.sp) }
}

@Composable
fun SessionDetailScreen(chat: Chat) {
    val h = hub
    val n = nav
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    var text by remember { mutableStateOf(chat.prompt) }
    var provider by remember { mutableStateOf(chat.provider) }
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
                    "cwd" to cwd.ifBlank { null },
                    "prompt" to prompt,
                    "mode" to mode.takeIf { provider == "codex" },
                    "approvalMode" to if (auto) "auto" else "safe",
                ))
                val nextJob = reply.s("jobId", reply.o("job").jobId())
                // A short task can finish over SSE before the send request returns.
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

    Column(Modifier.fillMaxSize().background(p.chat).padding(12.dp, 10.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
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
        val subtitle = when {
            waitingForJob -> "读取任务…"
            running || (job.isBlank() && metadata.running()) -> "正在运行"
            live.successful() -> "已运行完成"
            live.finished() -> "已停止"
            provider == "codex" -> "Codex"
            else -> "Antigravity"
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Glass {
                Row(Modifier.clickable { n.back() }.height(44.dp).padding(horizontal = 9.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Icon(painterResource(R.drawable.ic_back), "返回", Modifier.size(19.dp))
                    Text(chat.unread.toString(), Modifier.background(p.raised, CircleShape).padding(8.dp, 1.dp),
                        fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Bold)
                }
            }
            Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                Glass {
                    Column(Modifier.clickable { menu = true }.padding(14.dp, 5.dp),
                        horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(metadata.s("title", chat.title) + " ﹀", maxLines = 1,
                            overflow = TextOverflow.Ellipsis, fontSize = 14.sp,
                            lineHeight = 19.sp, fontWeight = FontWeight.SemiBold)
                        Text(subtitle, fontSize = 11.sp, lineHeight = 15.sp,
                            color = if (live.successful()) p.good else p.running)
                    }
                }
            }
            Box {
                Glass {
                    IconButton({ menu = true }, Modifier.size(44.dp)) {
                        Icon(Icons.Default.MoreVert, "更多", Modifier.rotate(90f))
                    }
                }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    if (provider == "antigravity" && id.isNotBlank()) {
                        listOf("pinned" to "置顶", "starred" to "星标").forEach { (flag, label) ->
                            val selected = metadata.s(flag, detail.s(flag)) == "true"
                            DropdownMenuItem(text = { Text(if (selected) "取消$label" else label) },
                                enabled = detail.isNotEmpty(), onClick = {
                                    menu = false
                                    c.launchTask(scope) {
                                        h.api("ai/sessions/antigravity/${enc(id)}", obj(flag to !selected), "PATCH")
                                        refresh++
                                    }
                                })
                        }
                    }
                    DropdownMenuItem(text = { Text("切换目录") }, onClick = { menu = false; tools = true })
                    DropdownMenuItem(text = { Text("新建任务") }, onClick = {
                        menu = false
                        n.open(Chat(provider, cwd = cwd))
                    })
                }
            }
        }
        if (id.isEmpty() && job.isEmpty()) {
            Segments(listOf("Codex", "Antigravity"), providers.indexOf(provider)) {
                if (!busy) provider = providers[it]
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
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = list,
            verticalArrangement = Arrangement.spacedBy(10.dp), contentPadding = PaddingValues(vertical = 6.dp)) {
            items(messages) { m -> Bubble(m) }
            if (showPrompt) item { Bubble(obj("role" to "user", "content" to lastPrompt)) }
            if (showOutput) item {
                Column(Modifier.padding(end = 16.dp).background(p.incoming, RoundedCornerShape(18.dp))
                    .padding(14.dp, 10.dp)) {
                    if (logs.isNotBlank()) SelectionContainer { MarkdownText(logs) }
                    if (error.isNotBlank()) SelectionContainer { Text(error.takeLast(24000), color = p.bad) }
                    if (info.isNotBlank()) Hint(info)
                }
            }
        }
        if (tools) Column(Modifier.heightIn(max = 190.dp).verticalScroll(rememberScrollState())) {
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
            Strip {
                listOf("汇报当前进度", "跑测试并总结", "清理并提交变更").forEach { prompt ->
                    SuggestionChip({ text = prompt }, { Text(prompt) }, shape = CircleShape)
                }
            }
        }
        if (running) {
            Row(Modifier.fillMaxWidth().background(p.incoming, CircleShape)
                .border(.6.dp, p.running.copy(alpha = .45f), CircleShape).padding(12.dp, 6.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                CircularProgressIndicator(Modifier.size(13.dp), color = p.running, strokeWidth = 2.dp)
                Text("正在运行", color = p.running, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                Text("·  " + logs.takeLast(240).trim().substringAfterLast('\n').ifBlank {
                    lastPrompt.ifBlank { chat.title }
                }, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, fontSize = 12.sp)
                Text("停止", Modifier.clip(CircleShape).background(p.bad.copy(alpha = .15f))
                    .clickable(enabled = !cancelling) { stop() }.padding(10.dp, 3.dp),
                    color = p.bad, fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Bold)
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
            Glass {
                IconButton({ tools = !tools }, Modifier.size(44.dp)) {
                    Icon(Icons.Default.Add, "工具", Modifier.rotate(if (tools) 45f else 0f))
                }
            }
            Glass(Modifier.weight(1f)) {
                Spacer(Modifier.width(16.dp))
                BasicTextField(text, { text = it }, Modifier.weight(1f).padding(vertical = 10.dp),
                    textStyle = TextStyle(color = p.ink, fontSize = 16.sp, lineHeight = 21.sp),
                    maxLines = 4, cursorBrush = androidx.compose.ui.graphics.SolidColor(p.running),
                    decorationBox = { field ->
                        Box {
                            if (text.isEmpty()) Text("信息 · " + if (provider == "codex") "Codex" else "Antigravity",
                                color = p.sub, maxLines = 1, fontSize = 15.sp)
                            field()
                        }
                    })
                IconButton({
                    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    runCatching { speech.launch(intent) }.onFailure { c.tip("系统语音识别不可用") }
                }, Modifier.size(40.dp)) {
                    Icon(painterResource(R.drawable.ic_mic), "语音转文字", Modifier.size(19.dp), tint = p.sub)
                }
                Box(Modifier.padding(5.dp).size(34.dp).clip(CircleShape)
                    .background(if (running) p.bad.copy(alpha = .15f) else p.blue)
                    .clickable(enabled = if (running) !cancelling else !waitingForJob && !busy && text.isNotBlank(),
                        onClickLabel = if (running) "停止" else "发送") {
                        if (running) stop() else submit()
                    }, contentAlignment = Alignment.Center) {
                    if (running) Box(Modifier.size(11.dp).background(p.bad, RoundedCornerShape(2.dp)))
                    else Icon(painterResource(R.drawable.ic_up), "发送", Modifier.size(21.dp), Color.White)
                }
            }
        }
    }
}

@Composable
private fun Bubble(message: Obj) {
    val user = message.s("role") == "user"
    val shape = if (user) RoundedCornerShape(20.dp, 20.dp, 4.dp, 20.dp)
        else RoundedCornerShape(20.dp, 20.dp, 20.dp, 4.dp)
    val fill = if (user) Modifier.background(p.outgoing, shape) else Modifier.background(p.incoming, shape)
    Box(Modifier.fillMaxWidth(), contentAlignment = if (user) Alignment.CenterEnd else Alignment.CenterStart) {
        Column(Modifier.fillMaxWidth(if (user) .76f else .95f).wrapContentWidth(
            if (user) Alignment.End else Alignment.Start).then(fill).padding(14.dp, 10.dp)) {
            if (!user) {
                Fold("思考过程", message.s("thinking"))
                Fold("工具调用", message["toolCalls"]?.toString().orEmpty())
            }
            SelectionContainer {
                CompositionLocalProvider(LocalContentColor provides when {
                    user -> Color.White
                    message.s("role") == "error" -> p.bad
                    else -> p.ink
                }) {
                    MarkdownText(message.s("content"))
                }
            }
        }
    }
}
