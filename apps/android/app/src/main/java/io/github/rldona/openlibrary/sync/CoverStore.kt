package io.github.rldona.openlibrary.sync

import androidx.compose.runtime.mutableIntStateOf
import java.io.File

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
        if (file(id).exists()) return true
        arrived.intValue
        // Looked at again after subscribing: it may have arrived in between.
        return file(id).exists()
    }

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
        synchronized(arrived) { arrived.intValue++ }
    }

    /** Deletes covers no edition uses any more. */
    fun retainOnly(ids: Set<String>) {
        dir.listFiles()?.forEach { f -> if (f.name.substringBefore('.') !in ids) f.delete() }
    }

    fun clear() {
        dir.deleteRecursively()
    }
}
