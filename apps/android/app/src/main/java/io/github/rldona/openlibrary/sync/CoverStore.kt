package io.github.rldona.openlibrary.sync

import android.graphics.BitmapFactory
import androidx.compose.runtime.mutableIntStateOf
import java.io.File
import java.util.concurrent.ConcurrentHashMap

/**
 * Cover thumbnails kept as plain files (not an LRU cache) so the whole library stays browsable with the
 * server off. Covers are content addressed: a file never changes once downloaded.
 */
class CoverStore(private val dir: File) {
    fun file(id: String): File = File(dir, "$id.jpg")

    /** Changes with every cover that arrives: whatever is on screen waiting for one looks again. */
    private val arrived = mutableIntStateOf(0)

    /** In a composable, a cover that is not there yet is drawn as soon as it is downloaded. */
    fun has(id: String): Boolean {
        if (stored(id)) return true
        arrived.intValue
        // Looked at again after subscribing: it may have arrived in between.
        return stored(id)
    }

    /** An empty file is what a power cut left of a cover saved by an older version: it is downloaded again. */
    private fun stored(id: String) = file(id).length() > 0

    private val widths = ConcurrentHashMap<String, Int>()

    /**
     * Width in pixels of the picture on the phone, null if it is not here. Thumbnails are never enlarged, so
     * under 400 px this is also the width of the original. Reads the file's header once: call it off the main thread.
     */
    fun width(id: String): Int? =
        widths[id] ?: file(id).takeIf { stored(id) }?.let(::imageSize)?.first?.also { widths[id] = it }

    /** Full-size version for the zoomable viewer, downloaded on demand. */
    fun fullFile(id: String): File = File(dir, "$id.full.jpg")

    fun putFull(id: String, bytes: ByteArray) {
        write(File(dir, "$id.full.part"), fullFile(id), bytes)
    }

    fun put(id: String, bytes: ByteArray) {
        write(File(dir, "$id.part"), file(id), bytes)
        synchronized(arrived) { arrived.intValue++ }
    }

    /** On disk before it gets its name: otherwise losing power can leave the name with nothing inside. */
    private fun write(tmp: File, target: File, bytes: ByteArray) {
        dir.mkdirs()
        tmp.outputStream().use {
            it.write(bytes)
            it.fd.sync()
        }
        tmp.renameTo(target)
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
