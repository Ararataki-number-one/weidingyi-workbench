package dev.weidingyi.workbench

import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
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
}
