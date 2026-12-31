package dev.weidingyi.workbench

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.*
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.sse.*

class HttpFailure(val status: Int) : IOException("HTTP $status")

data class Event(val name: String, val data: Obj)

class ConnectionManager(
    val config: Pairing,
    initial: String = "",
    requestLimitMs: Long = 0,
    val save: (String) -> Unit = {},
) {
    val active = MutableStateFlow(initial.takeIf { it in config.hosts } ?: config.hosts.first())
    val online = MutableStateFlow(false)
    internal val updates by lazy { UpdateSession(this) }

    private class Attempt {
        @Volatile var sent = false
    }

    private val client =
        OkHttpClient.Builder()
            .callTimeout(requestLimitMs, TimeUnit.MILLISECONDS)
            .eventListener(
                object : EventListener() {
                    override fun requestHeadersStart(call: Call) {
                        call.request().tag(Attempt::class.java)?.sent = true
                    }
                }
            )
            .connectTimeout(2, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .followRedirects(false)
            .retryOnConnectionFailure(false)
            .build()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    fun close() {
        scope.cancel()
        client.dispatcher.cancelAll()
        client.connectionPool.evictAll()
    }

    private fun request(host: String, path: String) =
        Request.Builder().url("$host/api/$path").header("Authorization", "Bearer ${config.token}")

    private fun success(host: String) {
        online.value = true
        if (active.value != host) {
            active.value = host
            save(host)
        }
    }

    private fun routes() = (listOf(active.value) + config.hosts).distinct()

    suspend fun bytes(
        path: String,
        body: Obj? = null,
        method: String = if (body == null) "GET" else "POST",
    ) =
        withContext(Dispatchers.IO) {
            var error: IOException? = null
            for (host in routes()) {
                ensureActive()
                val attempt = Attempt()
                try {
                    val req =
                        request(host, path)
                            .tag(Attempt::class.java, attempt)
                            .method(
                                method,
                                body?.toString()?.toRequestBody("application/json".toMediaType()),
                            )
                            .build()
                    client.newCall(req).execute().use {
                        if (!it.isSuccessful) throw HttpFailure(it.code)
                        val data = it.body?.bytes() ?: byteArrayOf()
                        success(host)
                        return@withContext data
                    }
                } catch (e: IOException) {
                    error = e
                    if (e is HttpFailure && e.status !in 500..599) throw e
                    // A lost response does not imply that an input or command was never executed.
                    if (method != "GET" && attempt.sent) throw e
                }
            }
            online.value = false
            throw error ?: IOException()
        }

    suspend fun api(
        path: String,
        body: Obj? = null,
        method: String = if (body == null) "GET" else "POST",
    ) = parse(bytes(path, body, method).decodeToString().ifBlank { "{}" })

    suspend fun verify(): Pairing {
        val health =
            try {
                api("health")
            } catch (e: HttpFailure) {
                if (e.status !in listOf(401, 403)) throw e
                null
            }
        if (health?.o("auth")?.s("authenticated") == "true") return config
        val login = api("auth/login", obj("token" to config.token))
        val next = Pairing(config.lan, config.tunnel, login.s("token", config.token))
        val check = ConnectionManager(next, active.value)
        try {
            require(check.api("health").o("auth").s("authenticated") == "true")
        } finally {
            check.close()
        }
        return next
    }

    // Keep the blocking reader on IO. awaitClose cancels the socket even during read().
    private val video = client.newBuilder().readTimeout(5, TimeUnit.SECONDS).build()

    fun frames(fps: Int): Flow<ByteArray> = callbackFlow<ByteArray> {
        require(fps in listOf(4, 8, 12))
        val host = active.value
        val path = "remote/stream?fps=$fps&quality=65&maxWidth=1280"
        val call = video.newCall(request(host, path).build())
        launch(Dispatchers.IO) {
            try {
                call.execute().use { response ->
                    if (!response.isSuccessful) throw HttpFailure(response.code)
                    val body = response.body ?: throw IOException("Missing MJPEG body")
                    val reader = MjpegFrameReader(body.byteStream())
                    success(host)
                    while (isActive) {
                        val frame = reader.nextFrame() ?: throw IOException("Stream ended")
                        if (trySend(frame).isClosed) break
                    }
                }
            } catch (e: IOException) {
                channel.close(e)
            }
        }
        awaitClose { call.cancel() }
    }.conflate()

    private val streams = client.newBuilder().readTimeout(90, TimeUnit.SECONDS).build()

    // The caller owns the call and closes its response. Hub redirects stay disabled.
    fun openStream(path: String): Call =
        streams.newCall(request(active.value, path.removePrefix("/api/")).build())

    private fun listen(host: String) =
        callbackFlow<Event> {
            val source =
                EventSources.createFactory(streams)
                    .newEventSource(
                        request(host, "events").build(),
                        object : EventSourceListener() {
                            override fun onOpen(eventSource: EventSource, response: Response) {
                                success(host)
                            }

                            override fun onClosed(eventSource: EventSource) {
                                channel.close()
                            }

                            override fun onFailure(
                                eventSource: EventSource,
                                t: Throwable?,
                                response: Response?,
                            ) {
                                channel.close()
                            }

                            override fun onEvent(
                                eventSource: EventSource,
                                id: String?,
                                type: String?,
                                data: String,
                            ) {
                                val record = runCatching { parse(data) }.getOrNull() ?: return
                                trySend(
                                    Event(
                                        type ?: record.s("type"),
                                        record["data"] as? Obj ?: record,
                                    )
                                )
                            }
                        },
                    )
            awaitClose { source.cancel() }
        }

    val events =
        flow {
                while (currentCoroutineContext().isActive) {
                    for (host in routes()) {
                        emitAll(listen(host))
                        delay(900)
                    }
                    delay(1500)
                }
            }
            .shareIn(scope, SharingStarted.WhileSubscribed(3000), 0)
}
