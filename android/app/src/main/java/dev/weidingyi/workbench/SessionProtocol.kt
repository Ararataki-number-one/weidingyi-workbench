package dev.weidingyi.workbench

data class Chat(
    val provider: String = "codex",
    val id: String = "",
    val title: String = "新建任务",
    val cwd: String = "",
    val prompt: String = "",
    val job: String = "",
    val unread: Int = 0,
)

fun Obj.chat() =
    Chat(
        s("provider", "codex"),
        s("sessionId", s("conversationId", s("id"))),
        s("title", "对话"),
        s("cwd"),
        job = s("activeJobId", s("runningJobId")),
    )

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
            "cancelled", "canceled",
            "succeeded",
            "finished",
        ) || s("exitCode").isNotEmpty()

internal fun Obj.running() = s("status") in setOf("running", "pending", "queued", "active") ||
    s("running") == "true" || s("activeJobId", s("runningJobId")).isNotBlank()

internal fun Obj.successful() = finished() && s("status") !in
    setOf("failed", "error", "cancelled", "canceled") && number("exitCode") == 0.0

// Session ids are scoped to the provider. A new job may not have a session id yet.
internal fun mergeSessions(sessions: List<Obj>, jobs: List<Obj>): List<Obj> {
    val byId = sessions.associateBy { it.s("provider") to it.chat().id }.toMutableMap()
    val result = mutableListOf<Obj>()
    val seen = mutableSetOf<Pair<String, String>>()
    for (job in jobs.sortedBy { it.finished() }) {
        val provider = job.s("provider", "codex")
        val id = job.s("sessionId").ifBlank { job.s("conversationId") }
        val key = provider to id
        if (id.isNotEmpty() && !seen.add(key)) continue
        val session = byId.remove(key) ?: obj()
        val newerRun = job.finished() && session.running() &&
            (session.s("runState") == "RUN_STATE_RUNNING" || session.s("updatedAt") > job.s("updatedAt"))
        val title = session.s("title").ifBlank { job.s("prompt").take(100).ifBlank { "任务详情" } }
        val preview = session.s("preview").ifBlank { job.s("prompt") }
        val tail = job.s("output").takeLast(300).trim()
        result += Obj(session + obj(
            "provider" to provider, "sessionId" to id, "title" to title,
            "cwd" to session.s("cwd", job.s("cwd")), "jobId" to job.jobId().takeUnless { newerRun },
            "status" to if (newerRun) "running" else job.s("status"),
            "exitCode" to job.s("exitCode").takeUnless { newerRun },
            "updatedAt" to maxOf(job.s("updatedAt"), session.s("updatedAt")),
            "preview" to when {
                newerRun -> preview
                job.finished() && !job.successful() -> job.s("error").takeLast(300).ifBlank { preview }
                else -> tail.ifBlank { preview }
            },
        ))
    }
    return (result + byId.values).sortedByDescending { it.s("updatedAt") }
        .sortedByDescending { it.s("pinned") == "true" }
}

internal fun Obj.readKey() = s("jobId").ifBlank {
    "${s("provider")}/${chat().id}/${s("updatedAt")}"
}

internal fun Obj.sessionKey() = "${s("provider")}/${chat().id}"
