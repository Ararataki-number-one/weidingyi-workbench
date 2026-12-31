package dev.weidingyi.workbench

import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.IOException
import java.io.InputStream

/** One reader per multipart response. Never buffer the complete response. */
class MjpegFrameReader(source: InputStream, private val maxBytes: Int = 4 * 1024 * 1024) {
    private val input = source.buffered(32 * 1024)

    fun nextFrame(): ByteArray? {
        var remaining = 16 * 1024
        var length: Int? = null
        var part = false
        while (true) {
            val line = StringBuilder()
            while (true) {
                if (--remaining < 0) throw IOException("Oversized MJPEG headers")
                when (val b = input.read()) {
                    -1 -> if (!part && line.isEmpty()) return null else throw EOFException()
                    10 -> break
                    13 -> Unit
                    else -> line.append(b.toChar())
                }
            }
            val header = line.toString().trim()
            when {
                header.startsWith("--") -> {
                    if (header.endsWith("--")) return null
                    part = true
                }
                part && header.isEmpty() -> break
                header.substringBefore(':').equals("Content-Length", true) -> {
                    length = header.substringAfter(':').trim().toIntOrNull()
                        ?.takeIf { it in 4..maxBytes } ?: throw IOException("Invalid MJPEG size")
                }
            }
        }
        val jpeg = if (length == null) readUntilEndMarker() else {
            val bytes = ByteArray(length)
            var offset = 0
            while (offset < bytes.size) {
                val count = input.read(bytes, offset, bytes.size - offset)
                if (count <= 0) throw EOFException()
                offset += count
            }
            bytes
        }
        if (jpeg[0] != 0xff.toByte() || jpeg[1] != 0xd8.toByte() ||
            jpeg[jpeg.lastIndex - 1] != 0xff.toByte() || jpeg.last() != 0xd9.toByte()
        ) throw IOException("Invalid JPEG markers")
        return jpeg
    }

    private fun readUntilEndMarker(): ByteArray {
        val frame = ByteArrayOutputStream()
        var last = -1
        while (frame.size() < maxBytes) {
            val b = input.read()
            if (b < 0) throw EOFException()
            frame.write(b)
            if (last == 0xff && b == 0xd9 && frame.size() >= 4) return frame.toByteArray()
            last = b
        }
        throw IOException("Oversized JPEG")
    }
}
