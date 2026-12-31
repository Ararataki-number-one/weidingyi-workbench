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
}
