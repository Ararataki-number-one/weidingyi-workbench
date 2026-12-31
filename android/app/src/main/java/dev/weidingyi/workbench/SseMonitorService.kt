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
                val job = event.data.jobData()
                if (event.name == "ai_job_update" && job.finished()) notifyJob(job)
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int) = START_NOT_STICKY

    private fun notifyJob(job: Obj) {
        val provider = job.s("provider", "codex")
        val session = job.s("sessionId", job.s("conversationId"))
        val id = job.jobId().ifBlank { session }
        if (id.isBlank() || !seen.add("$provider/$id")) return
        if (seen.size > 256) seen.remove(seen.first())
        val failed =
            job.s("status").lowercase() in listOf("error", "failed", "cancelled") ||
                job.number("exitCode") != 0.0
        val intent =
            Intent(this, MainActivity::class.java)
                .putExtra("session", session)
                .putExtra("provider", provider)
                .putExtra("job", job.jobId())
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP)
        val key = ("$provider/$id".hashCode() and 0x3fffffff) + 2
        val pending =
            PendingIntent.getActivity(
                this,
                key,
                intent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
        val notice =
            Notification.Builder(this, "jobs")
                .setSmallIcon(R.drawable.ic_launcher_foreground)
                .setContentTitle(provider + if (failed) " 任务异常" else " 任务完成")
                .setContentText("点击查看会话与输出")
                .setContentIntent(pending)
                .setAutoCancel(true)
                .build()
        if (manager.areNotificationsEnabled()) manager.notify(key, notice)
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
