package dev.weidingyi.workbench

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import kotlin.coroutines.coroutineContext
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request

private const val repo = "Ararataki-number-one/weidingyi-workbench"
internal const val releases = "https://github.com/$repo/releases/latest"
private const val latestApi = "https://api.github.com/repos/$repo/releases/latest"
private const val proxy = "/api/updater/download?asset=android-release"
private val checksum = Regex("[0-9a-fA-F]{64}")
private val version = Regex("[0-9]+(?:[.][0-9]+)*(?:-[0-9a-zA-Z-]+(?:[.][0-9a-zA-Z-]+)*)?")

data class UpdateInfo(
    val currentVersion: String,
    val latestVersion: String,
    val tag: String,
    val hasUpdate: Boolean,
    val notes: String,
    val releaseUrl: String,
    val apkUrl: String,
    val hubProxyPath: String,
    val expectedSha256: String,
    val apkSize: Long,
)

private fun String.withoutV() = trim().removePrefix("v").removePrefix("V")

// Compare digit strings without overflowing Int or Long on large build numbers.
private fun numeric(a: String, b: String): Int {
    val x = a.trimStart('0')
    val y = b.trimStart('0')
    return if (x.length != y.length) x.length.compareTo(y.length) else x.compareTo(y)
}

fun compareSemver(latest: String, current: String): Int {
    val a = latest.withoutV().substringBefore('+')
    val b = current.withoutV().substringBefore('+')
    val left = a.substringBefore('-').split('.')
    val right = b.substringBefore('-').split('.')
    for (i in 0 until maxOf(left.size, right.size)) {
        val result = numeric(left.getOrElse(i) { "0" }, right.getOrElse(i) { "0" })
        if (result != 0) return result
    }
    val pre = a.substringAfter('-', "")
    val other = b.substringAfter('-', "")
    if (pre.isEmpty() || other.isEmpty()) return pre.isEmpty().compareTo(other.isEmpty())
    val x = pre.split('.')
    val y = other.split('.')
    for (i in 0 until minOf(x.size, y.size)) {
        val xn = x[i].all { it in '0'..'9' }
        val yn = y[i].all { it in '0'..'9' }
        val result = when {
            xn && yn -> numeric(x[i], y[i])
            xn != yn -> if (xn) -1 else 1
            else -> x[i].compareTo(y[i])
        }
        if (result != 0) return result
    }
    return x.size.compareTo(y.size)
}

private fun MessageDigest.hex() = digest().joinToString("") {
    (it.toInt() and 255).toString(16).padStart(2, '0')
}

fun sha256Hex(bytes: InputStream): String {
    val digest = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(64 * 1024)
    while (true) {
        val n = bytes.read(buffer)
        if (n < 0) break
        digest.update(buffer, 0, n)
    }
    return digest.hex()
}

fun parseReleaseUpdate(json: Obj, currentVersion: String, fromHub: Boolean): UpdateInfo {
    val tag = if (fromHub) json.s("tag").ifBlank { "v" + json.s("latestVersion") }
        else json.s("tag_name")
    val latest = tag.withoutV()
    require(tag.length <= 100 && version.matches(latest.substringBefore('+'))) { "发布版本号无效" }
    val asset = if (fromHub) json.o("assets").o("androidRelease")
        else json.rows("assets").firstOrNull { it.s("name") == "weidingyi-android-release.apk" } ?: obj()
    val digest = if (fromHub) asset.s("sha256") else asset.s("digest")
    val hash = digest.lowercase().removePrefix("sha256:").takeIf(checksum::matches).orEmpty()
    val page = json.s(if (fromHub) "releaseUrl" else "html_url")
    return UpdateInfo(
        currentVersion = currentVersion,
        latestVersion = latest,
        tag = tag,
        hasUpdate = compareSemver(latest, currentVersion) > 0,
        notes = json.s(if (fromHub) "notes" else "body").trim(),
        releaseUrl = page.takeIf { it.startsWith("https://github.com/$repo/releases/") } ?: releases,
        apkUrl = asset.s(if (fromHub) "url" else "browser_download_url"),
        hubProxyPath = if (fromHub && asset.isNotEmpty()) proxy else "",
        expectedSha256 = hash,
        apkSize = asset.s("size").toLongOrNull()?.coerceAtLeast(0) ?: 0L,
    )
}

private val github by lazy {
    OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .followSslRedirects(false)
        .build()
}

private fun Call.Factory.direct(url: String): Call {
    val target = url.toHttpUrlOrNull() ?: throw UpdateFailure("发布链接无效")
    val release = target.isHttps && target.host == "github.com" &&
        target.encodedPath.startsWith("/$repo/releases/download/")
    if (url != latestApi && !release) throw UpdateFailure("发布链接无效")
    return newCall(Request.Builder().url(target).build())
}

suspend fun checkForUpdate(
    hub: ConnectionManager?,
    currentVersion: String,
    force: Boolean = false,
): UpdateInfo = queryRelease(hub, currentVersion, force, github)

internal suspend fun queryRelease(
    hub: ConnectionManager?,
    currentVersion: String,
    force: Boolean,
    client: Call.Factory,
): UpdateInfo = withContext(Dispatchers.IO) {
    if (hub != null) {
        val encoded = enc(currentVersion).replace("+", "%2B")
        val path = "updater/check?clientVersion=$encoded" + if (force) "&force=1" else ""
        try {
            return@withContext parseReleaseUpdate(hub.api(path), currentVersion, true)
        } catch (_: IOException) {
            // Offline or an older Hub without the updater route.
        } catch (_: IllegalArgumentException) {
            // An older gateway may return HTML or a different JSON schema.
        }
    }
    ensureActive()
    client.direct(latestApi).execute().use {
        if (!it.isSuccessful) throw HttpFailure(it.code)
        parseReleaseUpdate(parse(it.body?.string().orEmpty()), currentVersion, false)
    }
}

data class DownloadProgress(val downloaded: Long, val total: Long, val verifying: Boolean = false) {
    val percent: Int
        get() = if (total > 0) (downloaded * 100.0 / total).toInt().coerceIn(0, 100) else 0
}

internal class UpdateFailure(message: String) : IOException(message)

// A child Job cancels even a blocked socket read. Keep ownership of the temp file
// until execute()/use has unwound so a cancelled writer cannot race a retry.
private suspend fun Call.readApk(
    part: File,
    info: UpdateInfo,
    onProgress: (DownloadProgress) -> Unit,
) {
    val guard = Job(coroutineContext.job)
    guard.invokeOnCompletion { if (it != null) cancel() }
    try {
        execute().use { response ->
            if (!response.isSuccessful) throw HttpFailure(response.code)
            val body = response.body ?: throw UpdateFailure("安装包为空")
            val total = info.apkSize.takeIf { it > 0 } ?: body.contentLength().coerceAtLeast(0)
            val digest = MessageDigest.getInstance("SHA-256")
            var count = 0L
            var last = 0L
            onProgress(DownloadProgress(0, total))
            val input = body.byteStream()
            val buffer = ByteArray(64 * 1024)
            part.outputStream().buffered().use { out ->
                while (true) {
                    coroutineContext.ensureActive()
                    val n = input.read(buffer)
                    if (n < 0) break
                    count += n
                    if (total > 0 && count > total) throw UpdateFailure("安装包大小与发布信息不符")
                    out.write(buffer, 0, n)
                    digest.update(buffer, 0, n)
                    val now = System.nanoTime()
                    if (now - last >= 100_000_000L || count == total) {
                        onProgress(DownloadProgress(count, total))
                        last = now
                    }
                }
            }
            onProgress(DownloadProgress(count, total, verifying = true))
            if (count == 0L || (total > 0 && count != total)) throw UpdateFailure("安装包下载不完整")
            if (!digest.hex().equals(info.expectedSha256, true)) {
                throw UpdateFailure("SHA-256 校验失败，已删除损坏的安装包，请重新下载")
            }
        }
    } finally {
        guard.complete()
    }
}

private val apkLock = Mutex()

@Suppress("DEPRECATION")
suspend fun downloadUpdateApk(
    context: Context,
    hub: ConnectionManager?,
    info: UpdateInfo,
    onProgress: (DownloadProgress) -> Unit,
): File = withContext(Dispatchers.IO) {
    val apk = downloadToCache(context.cacheDir, hub, info, onProgress = onProgress)
    val archive = context.packageManager.getPackageArchiveInfo(apk.absolutePath, 0)
    if (archive?.packageName != context.packageName) {
        apk.delete()
        throw UpdateFailure("安装包无效或应用标识不匹配，已停止安装")
    }
    apk
}

internal suspend fun downloadToCache(
    cacheDir: File,
    hub: ConnectionManager?,
    info: UpdateInfo,
    client: Call.Factory = github,
    onProgress: (DownloadProgress) -> Unit,
): File = withContext(Dispatchers.IO) {
    apkLock.withLock {
        if (!checksum.matches(info.expectedSha256)) {
            throw UpdateFailure("缺少有效的 SHA-256，无法校验安装包，请重新检查更新")
        }
        val safeTag = info.tag.replace(Regex("[^A-Za-z0-9._-]"), "_").take(100)
        val dir = File(cacheDir, "updates").apply { mkdirs() }
        val apk = File(dir, "weidingyi-$safeTag.apk")
        val part = File(dir, "${apk.name}.part")
        part.delete()
        if (apk.isFile) {
            onProgress(DownloadProgress(apk.length(), apk.length(), verifying = true))
            if (apk.length() > 0 && apk.inputStream().use(::sha256Hex).equals(info.expectedSha256, true)) {
                return@withLock apk
            }
            apk.delete()
        }
        try {
            var proxyFailure: IOException? = null
            if (hub != null) {
                try {
                    hub.openStream(proxy).readApk(part, info, onProgress)
                } catch (failure: IOException) {
                    part.delete()
                    ensureActive()
                    if (info.apkUrl.isBlank()) throw failure
                    proxyFailure = failure
                }
            }
            if (hub == null || proxyFailure != null) {
                try {
                    client.direct(info.apkUrl).readApk(part, info, onProgress)
                } catch (fallback: IOException) {
                    ensureActive()
                    if (proxyFailure is UpdateFailure && fallback !is UpdateFailure) throw proxyFailure
                    throw fallback
                }
            }
            ensureActive()
            Files.move(part.toPath(), apk.toPath(), ATOMIC_MOVE)
            apk
        } finally {
            part.delete()
        }
    }
}

enum class InstallOutcome { NEEDS_PERMISSION, LAUNCHED }

fun installApk(context: Context, apkFile: File): InstallOutcome {
    val pm = context.packageManager
    if (!apkFile.isFile) throw UpdateFailure("安装包已被清理，请重新下载")
    if (!pm.canRequestPackageInstalls()) {
        context.startActivity(
            Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        )
        return InstallOutcome.NEEDS_PERMISSION
    }
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", apkFile)
    context.startActivity(
        Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    )
    return InstallOutcome.LAUNCHED
}
