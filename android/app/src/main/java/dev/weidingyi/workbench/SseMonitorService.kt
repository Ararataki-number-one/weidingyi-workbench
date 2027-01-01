package dev.weidingyi.workbench

import android.app.*
import android.content.Intent
import android.content.pm.ServiceInfo
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

class SseMonitorService : Service() {
    companion object {
        val running = MutableStateFlow(false)
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val manager by lazy { getSystemService(NotificationManager::class.java)!! }
    private val seen = linkedSetOf<String>()

    override fun onBind(intent: Intent?) = null

    override fun onCreate() {
        super.onCreate()
        manager.createNotificationChannel(
            NotificationChannel("monitor", "后台连接", NotificationManager.IMPORTANCE_LOW)
        )
        manager.createNotificationChannel(
            NotificationChannel("jobs", "AI 任务", NotificationManager.IMPORTANCE_DEFAULT)
        )
        val notification =
            Notification.Builder(this, "monitor")
                .setSmallIcon(R.drawable.ic_launcher_foreground)
                .setContentTitle("Undef")
                .setContentText("正在监听电脑任务")
                .setOngoing(true)
                .build()
        if (android.os.Build.VERSION.SDK_INT >= 29)
            startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        else startForeground(1, notification)
        running.value = true
        scope.launch {
            withContext(Dispatchers.IO) { Vault.load(applicationContext) }
            val h = Vault.current.value ?: return@launch stopSelf()
            h.events.collect { event ->
                when (event.name) {
                    "ai_job_update" -> {
                        val job = event.data.jobData()
                        if (job.finished()) notifyJob(job)
                    }
                    "ai_session_event" -> notifySessionEvent(event.data)
                }
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int) = START_STICKY

    private fun postNotice(
        dedupeKey: String,
        provider: String,
        session: String,
        jobId: String,
        failed: Boolean,
        title: String,
        preview: String,
    ) {
        if (dedupeKey.isBlank() || !seen.add(dedupeKey)) return
        if (seen.size > 256) seen.remove(seen.first())
        val label = if (provider == "antigravity") "Antigravity" else "Codex"
        val heading = label + if (failed) " 任务异常" else " 任务完成"
        val summary = title.ifBlank { "点击查看会话与输出" }
        val body = listOf(title, preview).filter { it.isNotBlank() }.joinToString("\n")
        val intent =
            Intent(this, MainActivity::class.java)
                .putExtra("session", session)
                .putExtra("provider", provider)
                .putExtra("job", jobId)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP)
        val key = (dedupeKey.hashCode() and 0x3fffffff) + 2
        val pending =
            PendingIntent.getActivity(
                this,
                key,
                intent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
        val builder =
            Notification.Builder(this, "jobs")
                .setSmallIcon(R.drawable.ic_launcher_foreground)
                .setContentTitle(heading)
                .setContentText(summary)
                .setContentIntent(pending)
                .setAutoCancel(true)
        if (body.isNotBlank()) builder.setStyle(Notification.BigTextStyle().bigText(body))
        if (manager.areNotificationsEnabled()) manager.notify(key, builder.build())
    }

    private fun notifyJob(job: Obj) {
        val provider = job.s("provider", "codex")
        val session = job.s("sessionId", job.s("conversationId"))
        val id = job.jobId().ifBlank { session }
        if (id.isBlank()) return
        val failed =
            job.s("status").lowercase() in listOf("error", "failed", "cancelled") ||
                job.number("exitCode") != 0.0
        val title = job.s("title").ifBlank { job.s("prompt").trim().take(48) }
        val preview = job.s("preview").ifBlank {
            if (failed) job.s("error").takeLast(140).trim()
            else job.s("output").takeLast(140).trim()
        }
        postNotice("job/$provider/$id", provider, session, job.jobId(), failed, title, preview)
    }

    private fun notifySessionEvent(ev: Obj) {
        val provider = ev.s("provider", "codex")
        val session = ev.s("sessionId", ev.s("conversationId"))
        val id = ev.s("id").ifBlank { "$provider/$session/${ev.s("updatedAt")}" }
        val failed = ev.s("status").lowercase() in listOf("error", "failed")
        postNotice(
            "session/$id",
            provider,
            session,
            "",
            failed,
            ev.s("title"),
            ev.s("preview"),
        )
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        stopSelf()
    }

    override fun onDestroy() {
        running.value = false
        scope.cancel()
        super.onDestroy()
    }
}
