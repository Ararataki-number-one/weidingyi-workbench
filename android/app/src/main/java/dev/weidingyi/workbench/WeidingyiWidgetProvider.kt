package dev.weidingyi.workbench

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import kotlinx.coroutines.*
import java.util.concurrent.atomic.AtomicInteger

class WeidingyiWidgetProvider : AppWidgetProvider() {
    companion object {
        private const val REFRESH = "dev.weidingyi.workbench.REFRESH_WIDGET"
        private val generation = AtomicInteger()

        private fun request(c: Context) =
            Intent(c, WeidingyiWidgetProvider::class.java).setAction(REFRESH)

        fun refresh(c: Context) {
            c.sendBroadcast(request(c))
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != REFRESH) {
            super.onReceive(context, intent)
            return
        }
        val manager = AppWidgetManager.getInstance(context)
        onUpdate(context, manager, manager.getAppWidgetIds(ComponentName(context, javaClass)))
    }

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        if (ids.isEmpty()) return
        val c = context.applicationContext
        val pending = goAsync()
        val revision = generation.incrementAndGet()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                Vault.load(c)
                val current = Vault.current.value
                // Bound both routes together to stay within the broadcast deadline.
                val state = current?.let {
                    val link = ConnectionManager(it.config, it.active.value, requestLimitMs = 3200)
                    try {
                        runCatching { link.api("overview") }.getOrNull()
                    } finally {
                        link.close()
                    }
                }
                if (revision != generation.get() || current !== Vault.current.value) return@launch
                val status = when {
                    current == null -> "未配对"
                    state == null -> "离线"
                    else -> "在线"
                }
                fun percent(key: String) = state?.o(key)?.s("percent")?.toDoubleOrNull()
                    ?.let { "${it.toInt()}%" } ?: "—"
                val active = state?.o("ai")?.takeIf { "active" in it }?.count("active")?.toString() ?: "—"
                val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
                val views = RemoteViews(c.packageName, R.layout.widget_weidingyi).apply {
                    setTextViewText(R.id.widget_status, status)
                    setTextColor(R.id.widget_status, if (state == null) 0xFFFFC383.toInt() else 0xFF7CE5B7.toInt())
                    setTextViewText(R.id.widget_ai, "活跃 AI 会话  $active")
                    setTextViewText(R.id.widget_metrics, "CPU  ${percent("cpu")}     RAM  ${percent("memory")}")
                    setOnClickPendingIntent(R.id.widget_card, PendingIntent.getActivity(
                        c, 0, Intent(c, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP), flags))
                    setOnClickPendingIntent(R.id.widget_refresh, PendingIntent.getBroadcast(c, 1, request(c), flags))
                }
                manager.updateAppWidget(ComponentName(c, WeidingyiWidgetProvider::class.java), views)
            } finally {
                pending.finish()
            }
        }
    }
}
