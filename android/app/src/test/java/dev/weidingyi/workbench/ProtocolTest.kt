package dev.weidingyi.workbench

import kotlinx.coroutines.flow.first
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.*
import org.junit.Test

class ProtocolTest {
    @Test
    fun dualAddress() {
        val code = "fixture+value"
        val result =
            pairing("https://example.org/?token=fixture%2Bvalue&lan=http%3A%2F%2F10.0.0.9%3A4318")
        assertEquals(code, result.token)
        assertEquals("https://example.org", result.tunnel)
        assertEquals("http://10.0.0.9:4318", result.lan)
        assertEquals(result.lan, result.hosts.first())
    }

    @Test
    fun publicHttpAndMissingCredentialsRejected() {
        assertTrue(runCatching { pairing("http://example.org", "fixture") }.isFailure)
        assertTrue(runCatching { pairing("https://example.org") }.isFailure)
    }

    @Test
    fun touchBounds() {
        assertEquals(0f to 0f, normalize(-10f, 0f, 1920, 1080))
        assertEquals(.5f to .5f, normalize(960f, 540f, 1920, 1080))
        assertEquals(1f to 1f, normalize(1920f, 1081f, 1920, 1080))
        assertTrue(runCatching { normalize(1f, 2f, 0, 100) }.isFailure)
    }

    @Test
    fun failoverAndStickyBearer() = runBlocking {
        MockWebServer().use { a ->
            MockWebServer().use { b ->
                a.enqueue(MockResponse().setResponseCode(503))
                repeat(2) { b.enqueue(MockResponse().setBody("{}")) }
                val h =
                    ConnectionManager(
                        Pairing(
                            a.url("/").toString().dropLast(1),
                            b.url("/").toString().dropLast(1),
                            "fixture",
                        )
                    )
                try {
                    repeat(2) { h.api("overview") }
                    assertEquals(1, a.requestCount)
                    assertEquals(2, b.requestCount)
                    val request = b.takeRequest()
                    assertEquals("/api/overview", request.path)
                    assertEquals("Bearer fixture", request.getHeader("Authorization"))
                } finally {
                    h.close()
                }
            }
        }
    }

    @Test
    fun noReplayOnUncertainWrite() = runBlocking {
        MockWebServer().use { a ->
            MockWebServer().use { b ->
                a.enqueue(MockResponse().setResponseCode(502))
                val h =
                    ConnectionManager(
                        Pairing(
                            a.url("/").toString().dropLast(1),
                            b.url("/").toString().dropLast(1),
                            "fixture",
                        )
                    )
                try {
                    assertTrue(
                        runCatching { h.api("remote/input", obj("type" to "click")) }.isFailure
                    )
                    assertEquals(0, b.requestCount)
                } finally {
                    h.close()
                }
            }
        }
    }

    @Test
    fun loginExchangesPairCodeAndRechecksHealth() = runBlocking {
        MockWebServer().use { s ->
            s.enqueue(MockResponse().setResponseCode(401))
            s.enqueue(MockResponse().setBody("""{"token":"issued-fixture"}"""))
            s.enqueue(MockResponse().setBody("""{"auth":{"authenticated":true}}"""))
            val h = ConnectionManager(Pairing(s.url("/").toString().dropLast(1), "", "fixture"))
            try {
                assertEquals("issued-fixture", h.verify().token)
                assertEquals("/api/health", s.takeRequest().path)
                assertEquals("/api/auth/login", s.takeRequest().path)
                assertEquals("Bearer issued-fixture", s.takeRequest().getHeader("Authorization"))
            } finally {
                h.close()
            }
        }
    }

    @Test
    fun sseReceivesAuthenticatedJob() = runBlocking {
        MockWebServer().use { s ->
            s.enqueue(
                MockResponse()
                    .setHeader("Content-Type", "text/event-stream")
                    .setBody(
                        "event: ai_job_update\ndata: {\"jobId\":\"test\",\"status\":\"completed\"}\n\n"
                    )
            )
            val h = ConnectionManager(Pairing(s.url("/").toString().dropLast(1), "", "fixture"))
            try {
                val event = withTimeout(8000) { h.events.first() }
                assertEquals("ai_job_update", event.name)
                assertEquals("test", event.data.s("jobId"))
                val request = s.takeRequest()
                assertEquals("/api/events", request.path)
                assertEquals("Bearer fixture", request.getHeader("Authorization"))
            } finally {
                h.close()
            }
        }
    }

    @Test
    fun zoomIdentityAndCenterPivot() {
        assertEquals(normalize(100f, 50f, 400, 200),
            normalizeZoomed(100f, 50f, 400, 200, 1f, 0f, 0f))
        assertEquals(.25f to .75f, normalizeZoomed(0f, 200f, 400, 200, 2f, 0f, 0f))
        assertEquals(.5f to .5f, normalizeZoomed(200f, 100f, 400, 200, 4f, 0f, 0f))
    }

    @Test
    fun zoomTranslationAndBounds() {
        assertEquals(.375f to .75f, normalizeZoomed(200f, 150f, 400, 200, 2f, 100f, -50f))
        assertEquals(0f to 1f, normalizeZoomed(-30f, 220f, 400, 200, 2f, 200f, -100f))
        assertEquals(1f to 0f, normalizeZoomed(410f, -5f, 400, 200, 2f, -200f, 100f))
        assertTrue(runCatching { normalizeZoomed(1f, 2f, 10, 20, 0f, 0f, 0f) }.isFailure)
    }

    @Test
    fun markdownFencesPreserveLiterals() {
        val blocks = parseMarkdown("# 标题\n```kt\n  **原样**\n- x\n```\n### 尾部")
        assertEquals(3, blocks.size)
        assertEquals(1, (blocks.first() as MarkdownBlock.Line).level)
        assertEquals(MarkdownBlock.Code("kt", "  **原样**\n- x"), blocks[1])
        assertEquals(3, (blocks.last() as MarkdownBlock.Line).level)
        assertEquals(MarkdownBlock.Code("", "未结束"), parseMarkdown("```\n未结束").single())
    }

    @Test
    fun markdownInlineAndLists() {
        val lines = parseMarkdown("## **粗体** `x`\n- 项目\n2. `**literal**`\n* 未闭合 **")
            .filterIsInstance<MarkdownBlock.Line>()
        assertEquals(2, lines.first().level)
        assertEquals(listOf(Inline("粗体", bold = true), Inline(" "), Inline("x", code = true)), lines.first().spans)
        assertEquals(listOf("", "•", "2.", "•"), lines.map { it.marker })
        assertEquals(Inline("**literal**", code = true), lines[2].spans.single())
        assertEquals("未闭合 **", lines.last().spans.single().text)
    }

    @Test
    fun mjpegMultipleFramesAcrossFragmentedReads() {
        val a = byteArrayOf(-1, -40, 13, 10, 0, -1, -39)
        val b = byteArrayOf(-1, -40, 42, -1, -39)
        val stream = "--frame\r\nContent-Type: image/jpeg\r\ncontent-length: 7\r\n\r\n".encodeToByteArray() +
            a + "\r\n--frame\r\nContent-Type: image/jpeg\r\n\r\n".encodeToByteArray() +
            b + "\r\n--frame--\r\n".encodeToByteArray()
        val reader = MjpegFrameReader(object : java.io.ByteArrayInputStream(stream) {
            override fun read(buffer: ByteArray, offset: Int, length: Int) =
                super.read(buffer, offset, minOf(2, length))
        })
        assertArrayEquals(a, reader.nextFrame())
        assertArrayEquals(b, reader.nextFrame())
        assertNull(reader.nextFrame())
    }

    @Test
    fun mjpegRejectsOversizedAndTruncatedFrames() {
        for (size in listOf("9", "-1", "bad", "6")) {
            val data = "--frame\r\nContent-Length: $size\r\n\r\n".encodeToByteArray() +
                byteArrayOf(-1, -40, -1, -39)
            assertThrows(java.io.IOException::class.java) {
                MjpegFrameReader(data.inputStream(), 8).nextFrame()
            }
        }
    }

    @Test
    fun shareIntentCleansPlainTextAndKeepsLinks() {
        assertEquals("", ShareIntent.clean(null))
        assertEquals("", ShareIntent.clean(" \u0000\n\t"))
        assertEquals("说明\nhttps://example.org/?a=1&b=2\nA\tB",
            ShareIntent.clean("\uFEFF 说明\r\nhttps://example.org/?a=1&b=2\rA\tB\u0000  "))
    }

    @Test
    fun mjpegUsesAuthenticatedStream() = runBlocking {
        MockWebServer().use { server ->
            val frame = byteArrayOf(-1, -40, 1, -1, -39)
            server.enqueue(MockResponse().setBody(okio.Buffer()
                .writeUtf8("--frame\r\nContent-Length: 5\r\n\r\n").write(frame)))
            val h = ConnectionManager(Pairing(server.url("/").toString().dropLast(1), "", "fixture"))
            try {
                assertArrayEquals(frame, withTimeout(8000) { h.frames(8).first() })
                val req = server.takeRequest()
                assertEquals("/api/remote/stream?fps=8&quality=65&maxWidth=1280", req.path)
                assertEquals("Bearer fixture", req.getHeader("Authorization"))
            } finally {
                h.close()
            }
        }
    }

    @Test
    fun sessionMergeKeepsProviderAndPrefersActiveJob() {
        val codex = obj("provider" to "codex", "id" to "same", "title" to "C")
        val other = obj("provider" to "antigravity", "id" to "same", "title" to "A")
        val jobs = listOf(
            obj("provider" to "codex", "sessionId" to "same", "id" to "old", "status" to "completed"),
            obj("provider" to "codex", "sessionId" to "same", "id" to "active", "status" to "running"),
            obj("provider" to "antigravity", "conversationId" to "same", "id" to "done", "status" to "completed"),
            obj("provider" to "codex", "id" to "new", "status" to "running")
        )
        val rows = mergeSessions(listOf(codex, other), jobs)
        assertEquals(3, rows.size)
        assertEquals("active", rows.single { it.s("title") == "C" }.s("jobId"))
        assertEquals("done", rows.single { it.s("title") == "A" }.s("jobId"))
        assertEquals("", rows.single { it.s("jobId") == "new" }.chat().id)
    }

    private val abcHash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    private val apkUrl = "https://github.com/Ararataki-number-one/weidingyi-workbench/releases/download/v0.4.0/weidingyi-android-release.apk"
    private val hubJson = """
        {"latestVersion":"0.4.0","tag":"v0.4.0","hubVersion":"0.6.0","hasUpdate":false,
         "notes":"修复连接","assets":{"androidRelease":{
          "name":"weidingyi-android-release.apk","url":"$apkUrl","sha256":"$abcHash","size":3}}}
    """.trimIndent()

    @Test
    fun semanticVersionsUseNumericComponents() {
        assertTrue(compareSemver("0.4.0", "0.3.0") > 0)
        assertTrue(compareSemver("v0.10.0", "v0.9.0") > 0)
        assertTrue(compareSemver("v0.4.1", "1.0.0") < 0)
        assertEquals(0, compareSemver("v0.4.0", "0.4.0"))
        assertEquals(0, compareSemver("0.4+build.123", "0.4.0+456"))
        assertTrue(compareSemver("1.99999999999999999999.0", "1.22.0") > 0)
    }

    @Test
    fun prereleasePrecedence() {
        val order = listOf("alpha", "alpha.1", "alpha.beta", "beta", "beta.2", "beta.11", "rc.1")
            .map { "v0.4.0-$it" } + "0.4.0"
        for ((a, b) in order.zipWithNext()) {
            assertTrue(compareSemver(a, b) < 0)
            assertTrue(compareSemver(b, a) > 0)
        }
        assertEquals(0, compareSemver("0.4.0-rc.1+abc", "v0.4.0-rc.1"))
    }

    @Test
    fun hubReleaseUsesAndroidAssetAndLocalVersion() {
        val info = parseReleaseUpdate(parse(hubJson), "0.3.0", true)
        assertTrue(info.hasUpdate)
        assertEquals("0.4.0", info.latestVersion)
        assertEquals("v0.4.0", info.tag)
        assertEquals("修复连接", info.notes)
        assertEquals("/api/updater/download?asset=android-release", info.hubProxyPath)
        assertEquals(apkUrl, info.apkUrl)
        assertEquals(abcHash, info.expectedSha256)
        assertEquals(3L, info.apkSize)
        assertFalse(parseReleaseUpdate(parse(hubJson), "0.4.1", true).hasUpdate)
    }

    @Test
    fun githubSelectsReleaseDigestAndExcludesDebug() {
        val page = "https://github.com/Ararataki-number-one/weidingyi-workbench/releases/tag/v0.4.0"
        val json = parse("""
            {"tag_name":"v0.4.0","html_url":"$page","body":"正式版","assets":[
                {"name":"weidingyi-android-debug.apk","size":50},
                {"name":"weidingyi-android-release.apk","browser_download_url":"$apkUrl",
                 "digest":"sha256:${abcHash.uppercase()}","size":3}]}
        """)
        val info = parseReleaseUpdate(json, "0.4.0", false)
        assertFalse(info.hasUpdate)
        assertEquals("正式版", info.notes)
        assertEquals(page, info.releaseUrl)
        assertEquals(apkUrl, info.apkUrl)
        assertEquals(abcHash, info.expectedSha256)
        assertEquals(3L, info.apkSize)
        assertEquals("", info.hubProxyPath)
        val debug = parse("""{"tag_name":"v1.0.0","assets":[{"name":"weidingyi-android-debug.apk"}]}""")
        assertEquals("", parseReleaseUpdate(debug, "0.4.0", false).apkUrl)
    }

    @Test
    fun streamingSha256VectorsAndMismatch() {
        assertEquals(abcHash, sha256Hex("abc".byteInputStream()))
        assertNotEquals(abcHash, sha256Hex("abd".byteInputStream()))
        assertEquals("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            sha256Hex("".byteInputStream()))
        assertEquals("cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0",
            sha256Hex("a".repeat(1_000_000).byteInputStream()))
    }

    private fun withUpdater(block: suspend (MockWebServer, ConnectionManager, java.io.File) -> Unit) {
        val cache = java.nio.file.Files.createTempDirectory("update-test").toFile()
        try {
            MockWebServer().use { server ->
                val h = ConnectionManager(Pairing(server.url("/").toString().dropLast(1), "", "fixture"))
                try {
                    runBlocking { withTimeout(8000) { block(server, h, cache) } }
                } finally {
                    h.close()
                }
            }
        } finally {
            cache.deleteRecursively()
        }
    }

    @Test
    fun authenticatedUpdateCheckDownloadAndCacheReuse() = withUpdater { server, h, cache ->
        server.enqueue(MockResponse().setBody(hubJson))
        server.enqueue(MockResponse().setBody("abc"))
        val info = checkForUpdate(h, "0.3.0", force = true).copy(apkUrl = "")
        val check = server.takeRequest()
        assertEquals("/api/updater/check?clientVersion=0.3.0&force=1", check.path)
        assertEquals("Bearer fixture", check.getHeader("Authorization"))
        val events = mutableListOf<DownloadProgress>()
        val apk = downloadToCache(cache, h, info) { events.add(it) }
        val request = server.takeRequest()
        assertEquals(info.hubProxyPath, request.path)
        assertEquals("Bearer fixture", request.getHeader("Authorization"))
        assertEquals("abc", apk.readText())
        assertEquals("weidingyi-v0.4.0.apk", apk.name)
        assertEquals(100, events.last().percent)
        assertTrue(events.last().verifying)
        assertEquals(apk, downloadToCache(cache, h, info) {})
        assertEquals(2, server.requestCount)
        assertEquals(listOf(apk), apk.parentFile!!.listFiles()!!.toList())
    }

    @Test
    fun oldHubFallsBackToGithubWithoutBearer() = withUpdater { server, h, cache ->
        server.enqueue(MockResponse().setResponseCode(404))
        server.enqueue(MockResponse().setBody("""
            {"tag_name":"v0.4.0","assets":[{"name":"weidingyi-android-release.apk",
             "size":3,"digest":"sha256:$abcHash","browser_download_url":"$apkUrl"}]}
        """))
        server.enqueue(MockResponse().setResponseCode(404))
        server.enqueue(MockResponse().setBody("abc"))
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val local = server.url(request.url.encodedPath)
            chain.proceed(request.newBuilder().url(local).build())
        }.build()
        val info = queryRelease(h, "0.3.0", false, client)
        val apk = downloadToCache(cache, h, info, client) {}
        assertEquals("abc", apk.readText())
        assertEquals("/api/updater/check?clientVersion=0.3.0", server.takeRequest().path)
        val githubCheck = server.takeRequest()
        assertEquals("/repos/Ararataki-number-one/weidingyi-workbench/releases/latest", githubCheck.path)
        assertNull(githubCheck.getHeader("Authorization"))
        val proxy = server.takeRequest()
        assertEquals("/api/updater/download?asset=android-release", proxy.path)
        assertEquals("Bearer fixture", proxy.getHeader("Authorization"))
        val githubApk = server.takeRequest()
        assertEquals(apkUrl.removePrefix("https://github.com"), githubApk.path)
        assertNull(githubApk.getHeader("Authorization"))
    }

    @Test
    fun badDigestRejectsCacheAndRemovesPartialFile() = withUpdater { server, h, cache ->
        val info = parseReleaseUpdate(parse(hubJson), "0.3.0", true).copy(apkUrl = "")
        val dir = cache.resolve("updates").apply { mkdirs() }
        dir.resolve("weidingyi-v0.4.0.apk").writeText("bad")
        server.enqueue(MockResponse().setBody("bad"))
        val error = runCatching { downloadToCache(cache, h, info) {} }.exceptionOrNull()
        assertTrue(error is UpdateFailure && error.message.orEmpty().contains("SHA-256"))
        assertTrue(dir.listFiles()!!.isEmpty())
        val missing = info.copy(expectedSha256 = "")
        assertTrue(runCatching { downloadToCache(cache, h, missing) {} }.exceptionOrNull() is UpdateFailure)
        assertEquals(1, server.requestCount)
    }

    @Test
    fun cancellingDownloadDiscardsPartWithoutRetry() = withUpdater { server, h, cache ->
        val info = parseReleaseUpdate(parse(hubJson), "0.3.0", true)
        server.enqueue(MockResponse().setBody("abc"))
        kotlinx.coroutines.coroutineScope {
            val job = launch {
                downloadToCache(cache, h, info) { if (it.downloaded > 0) cancel() }
            }
            job.join()
            assertTrue(job.isCancelled)
        }
        assertTrue(cache.resolve("updates").listFiles()!!.isEmpty())
        assertEquals(1, server.requestCount)
    }
}
