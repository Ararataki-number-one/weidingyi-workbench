package dev.weidingyi.workbench

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.*
import androidx.compose.ui.unit.*
import kotlinx.coroutines.*

val providers = listOf("codex", "antigravity")

fun Obj.jobData() = this["job"] as? Obj ?: this

fun Obj.jobId() = s("jobId", s("id"))

fun Obj.finished() =
    s("status").lowercase() in
        setOf(
            "completed",
            "success",
            "done",
            "failed",
            "error",
            "cancelled",
            "succeeded",
            "finished",
        ) || s("exitCode").isNotEmpty()

@Composable
fun SessionRow(item: Obj) {
    val n = nav
    Bento(click = { n.open(item.chat()) }) {
        Hint("${item.s("provider")}  ·  ${item.s("model")}  ${item.s("status")}")
        Text(item.s("title", "未命名对话"), fontWeight = FontWeight.SemiBold, maxLines = 2)
        Text(item.s("preview"), color = p.sub, fontSize = 14.sp, maxLines = 2)
    }
}

@Composable
fun AiScreen() {
    val n = nav
    var provider by remember { mutableIntStateOf(0) }
    var query by remember { mutableStateOf("") }
    var term by remember { mutableStateOf("") }
    LaunchedEffect(query) {
        delay(320)
        term = query
    }
    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Heading("AI 对话")
            Spacer(Modifier.weight(1f))
            Button({ n.open(Chat(if (provider == 2) "antigravity" else "codex")) }) {
                Text("＋ 新建任务")
            }
        }
        Segments(listOf("全部", "Codex", "Antigravity"), provider) { provider = it }
        Field("搜索会话", query) { query = it }
        val name = listOf("all", "codex", "antigravity")[provider]
        val rows =
            remote("ai/sessions?provider=$name&q=${enc(term)}&limit=60", interval = 15000)
                .rows("sessions")
        val jobs = remote("ai/jobs", interval = 8000)
        LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            items(
                jobs
                    .rows("jobs")
                    .ifEmpty { jobs.rows("items") }
                    .filter { !it.finished() && (name == "all" || it.s("provider") == name) }
            ) { job ->
                Bento(
                    click = {
                        n.open(
                            Chat(
                                job.s("provider", "codex"),
                                job.s("sessionId", job.s("conversationId")),
                                "任务详情",
                                job = job.jobId(),
                            )
                        )
                    }
                ) {
                    StatusPill("${job.s("provider")} · ${job.s("status")}", true)
                    Text(job.s("prompt", "查看任务输出"), maxLines = 2)
                }
            }
            items(rows) { SessionRow(it) }
        }
    }
}

@Composable
fun Fold(title: String, body: String) {
    if (body.isBlank() || body == "[]" || body == "null") return
    var open by remember(body) { mutableStateOf(false) }
    TextButton({ open = !open }) { Text((if (open) "▾ " else "▸ ") + title) }
    if (open) SelectionContainer { Text(body, color = p.sub, fontSize = 13.sp) }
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
    val list = rememberLazyListState()
    fun update(data: Obj) {
        live = data
        if (id.isEmpty()) id = data.s("sessionId", data.s("conversationId"))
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
            if (sameSession && job.isEmpty()) job = data.jobId()
            if (data.jobId() == job) update(data)
        }
    }
    Column(Modifier.fillMaxSize().padding(horizontal = 14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton({ n.back() }) { Text("← 返回") }
            Text(chat.title, Modifier.weight(1f), maxLines = 1, fontWeight = FontWeight.Bold)
            TextButton({ n.open(Chat(provider, cwd = cwd)) }) { Text("新建") }
        }
        if (id.isEmpty() && job.isEmpty()) {
            Segments(listOf("Codex", "Antigravity"), providers.indexOf(provider)) {
                provider = providers[it]
            }
            Field("工作目录（可选）", cwd) { cwd = it }
        }
        val detail =
            remote(if (id.isEmpty()) "" else "ai/sessions/${enc(provider)}/${enc(id)}", refresh)
        val messages = detail.rows("messages").ifEmpty { detail.rows("items") }
        val snapshot =
            remote(if (job.isEmpty() || live.finished()) "" else "ai/jobs/${enc(job)}", job, 3000)
        LaunchedEffect(snapshot) { if (snapshot.isNotEmpty()) update(snapshot.jobData()) }
        LaunchedEffect(messages.size, job) {
            if (messages.isNotEmpty() || job.isNotEmpty())
                list.scrollToItem(
                    messages.size.coerceAtMost(
                        (list.layoutInfo.totalItemsCount - 1).coerceAtLeast(0)
                    )
                )
        }
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth(),
            state = list,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            items(messages) { m ->
                val user = m.s("role") == "user"
                Surface(
                    Modifier.fillMaxWidth()
                        .padding(
                            start = if (user) 36.dp else 0.dp,
                            end = if (user) 0.dp else 24.dp,
                        ),
                    shape = RoundedCornerShape(20.dp),
                    color = if (user) p.accent.copy(alpha = .12f) else p.card,
                ) {
                    Column(Modifier.padding(14.dp)) {
                        Hint(m.s("name", m.s("role")) + "  " + m.s("model"))
                        Fold("思考过程", m.s("thinking"))
                        Fold("工具调用", m["toolCalls"]?.toString().orEmpty())
                        SelectionContainer {
                            Text(
                                m.s("content"),
                                color = if (m.s("role") == "error") p.bad else p.ink,
                            )
                        }
                    }
                }
            }
            if (job.isNotEmpty())
                item {
                    Bento {
                        Hint("任务 · ${live.s("status","等待输出")}  退出码 ${live.s("exitCode","—")}")
                        SelectionContainer {
                            Text(
                                logs + live.s("error", live.s("stderr")) + live.s("message"),
                                fontFamily = FontFamily.Monospace,
                                fontSize = 13.sp,
                            )
                        }
                    }
                }
        }
        Strip {
            if (provider == "codex")
                listOf("queue", "exec").forEach {
                    FilterChip(mode == it, { mode = it }, { Text(it) })
                }
            FilterChip(auto, { auto = !auto }, { Text(if (auto) "全自动托管" else "安全审批") })
            Button(
                {
                    busy = true
                    c.launchTask(scope) {
                        try {
                            val reply =
                                h.api(
                                    "ai/send",
                                    obj(
                                        "provider" to provider,
                                        "sessionId" to id.ifBlank { null },
                                        "conversationId" to id.takeIf { it.isNotBlank() && provider == "antigravity" },
                                        "cwd" to cwd.ifBlank { null },
                                        "prompt" to text,
                                        "mode" to mode.takeIf { provider == "codex" },
                                        "approvalMode" to if (auto) "auto" else "safe",
                                    ),
                                )
                            job = reply.s("jobId")
                            logs = ""
                            update(reply)
                            text = ""
                            refresh++
                        } finally {
                            busy = false
                        }
                    }
                },
                enabled = !busy && text.isNotBlank(),
            ) {
                Text("发送")
            }
        }
        Field("给 $provider 发送消息", text, multi = true) { text = it }
    }
}
