package io.github.rldona.openlibrary.sync

import android.graphics.BitmapFactory
import java.io.File
import java.util.concurrent.ConcurrentHashMap

/**
 * Cover thumbnails kept as plain files (not an LRU cache) so the whole library stays browsable with the
 * server off. Covers are content addressed: a file never changes once downloaded.
 */
class CoverStore(private val dir: File) {
    fun file(id: String): File = File(dir, "$id.jpg")

    fun has(id: String): Boolean = file(id).exists()

    private val widths = ConcurrentHashMap<String, Int>()

    /**
     * Width in pixels of the picture on the phone, null if it is not here. Thumbnails are never enlarged, so
     * under 400 px this is also the width of the original. Reads the file's header once: call it off the main thread.
     */
    fun width(id: String): Int? =
        widths[id] ?: file(id).takeIf { it.exists() }?.let(::imageSize)?.first?.also { widths[id] = it }

    /** Full-size version for the zoomable viewer, downloaded on demand. */
    fun fullFile(id: String): File = File(dir, "$id.full.jpg")

    fun putFull(id: String, bytes: ByteArray) {
        dir.mkdirs()
        val tmp = File(dir, "$id.full.part")
        tmp.writeBytes(bytes)
        tmp.renameTo(fullFile(id))
    }

    fun put(id: String, bytes: ByteArray) {
        dir.mkdirs()
        val tmp = File(dir, "$id.part")
        tmp.writeBytes(bytes)
        tmp.renameTo(file(id))
    }

    /** Deletes covers no edition uses any more. */
    fun retainOnly(ids: Set<String>) {
        dir.listFiles()?.forEach { f -> if (f.name.substringBefore('.') !in ids) f.delete() }
    }

    fun clear() {
        dir.deleteRecursively()
    }
}

/** Width and height in pixels, without decoding the picture; null if the file is not one. */
fun imageSize(file: File): Pair<Int, Int>? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, bounds)
    return (bounds.outWidth to bounds.outHeight).takeIf { it.first > 0 && it.second > 0 }
}
