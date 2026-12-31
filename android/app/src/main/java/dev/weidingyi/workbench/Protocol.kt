package dev.weidingyi.workbench

import kotlinx.serialization.json.*
import okhttp3.HttpUrl.Companion.toHttpUrl

typealias Obj = JsonObject

fun Obj.s(key: String, fallback: String = "") =
    (get(key) as? JsonPrimitive)?.contentOrNull ?: fallback

fun Obj.o(key: String) = get(key) as? Obj ?: Obj(emptyMap())

fun Obj.rows(key: String) = (get(key) as? JsonArray)?.filterIsInstance<Obj>().orEmpty()

fun Obj.number(key: String) = s(key).toDoubleOrNull() ?: 0.0

fun Obj.count(key: String) =
    (get(key) as? JsonArray)?.size ?: s(key).toIntOrNull() ?: o(key).s("count").toIntOrNull() ?: 0

fun obj(vararg entries: Pair<String, Any?>) = buildJsonObject {
    for ((k, v) in entries) when (v) {
        null -> Unit
        is Boolean -> put(k, v)
        is Number -> put(k, v)
        is JsonElement -> put(k, v)
        else -> put(k, v.toString())
    }
}

fun parse(value: String): Obj =
    when (val e = Json.parseToJsonElement(value)) {
        is Obj -> e
        is JsonArray -> obj("items" to e)
        else -> obj("value" to e)
    }

fun enc(value: String) =
    okhttp3.HttpUrl.Builder()
        .scheme("https")
        .host("localhost")
        .addPathSegment(value)
        .build()
        .encodedPath
        .drop(1)

class Pairing(val lan: String, val tunnel: String, val token: String) {
    val hosts = listOf(lan, tunnel).filter(String::isNotBlank).distinct()

    init {
        require(hosts.isNotEmpty() && token.isNotBlank() && token.all { it.code in 33..126 })
    }
}

private fun localIPv4(host: String): Boolean {
    val parts = host.split('.').map { it.toIntOrNull() ?: return false }
    return parts.size == 4 &&
        parts.all { it in 0..255 } &&
        (parts[0] in listOf(10, 127) ||
            (parts[0] == 192 && parts[1] == 168) ||
            (parts[0] == 172 && parts[1] in 16..31))
}

fun origin(value: String, secure: Boolean = false): String {
    if (value.isBlank()) return ""
    val u = value.trim().toHttpUrl()
    require(u.username.isEmpty() && u.password.isEmpty())
    require(
        u.isHttps ||
            (!secure && (localIPv4(u.host) || u.host == "localhost" || u.host.endsWith(".local")))
    )
    return u.newBuilder()
        .encodedPath("/")
        .query(null)
        .fragment(null)
        .build()
        .toString()
        .trimEnd('/')
}

fun pairing(link: String, code: String = "", backup: String = ""): Pairing {
    val url = link.trim().toHttpUrl()
    val lan = url.queryParameter("lan") ?: if (url.isHttps) backup else link
    val tunnel = if (url.isHttps) link else backup
    return Pairing(
        origin(lan),
        origin(tunnel, true),
        code.trim().ifEmpty { url.queryParameter("token").orEmpty() },
    )
}

fun normalize(x: Float, y: Float, width: Int, height: Int): Pair<Float, Float> {
    require(width > 0 && height > 0 && x.isFinite() && y.isFinite())
    return (x / width).coerceIn(0f, 1f) to (y / height).coerceIn(0f, 1f)
}

// Invert graphicsLayer's center pivot. Pan is measured in viewport pixels.
fun normalizeZoomed(
    tapX: Float, tapY: Float, viewW: Int, viewH: Int,
    scale: Float, panX: Float, panY: Float,
): Pair<Float, Float> {
    require(scale in 1f..4f && panX.isFinite() && panY.isFinite())
    val cx = viewW / 2f
    val cy = viewH / 2f
    return normalize(cx + (tapX - cx - panX) / scale, cy + (tapY - cy - panY) / scale, viewW, viewH)
}
