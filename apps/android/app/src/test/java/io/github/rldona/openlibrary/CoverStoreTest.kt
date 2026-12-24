package io.github.rldona.openlibrary

import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.snapshots.Snapshot
import io.github.rldona.openlibrary.sync.CoverStore
import java.nio.file.Files
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CoverStoreTest {
    @Test
    fun aCoverLeftEmptyByAPowerCutIsMissing() {
        val covers = CoverStore(Files.createTempDirectory("covers").toFile())
        covers.file("a").createNewFile()
        assertFalse(covers.has("a"))
        covers.put("a", byteArrayOf(1))
        assertTrue(covers.has("a"))
    }

    @Test
    fun whoeverWaitsForACoverLearnsThatItArrived() = runBlocking {
        val covers = CoverStore(Files.createTempDirectory("covers").toFile())
        assertFalse(covers.has("a"))
        val waiting = async(start = CoroutineStart.UNDISPATCHED) { snapshotFlow { covers.has("a") }.first { it } }
        covers.put("b", byteArrayOf(1))
        Snapshot.sendApplyNotifications()
        assertFalse(waiting.isCompleted)
        covers.put("a", byteArrayOf(1))
        Snapshot.sendApplyNotifications()
        assertTrue(withTimeout(5_000) { waiting.await() })
    }
}
