package io.github.rldona.openlibrary

import android.content.Context
import android.graphics.Bitmap
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.rldona.openlibrary.core.CoverSearchQuery
import io.github.rldona.openlibrary.data.AppDatabase
import io.github.rldona.openlibrary.data.DeviceSession
import io.github.rldona.openlibrary.network.ApiClient
import io.github.rldona.openlibrary.network.ApiException
import io.github.rldona.openlibrary.network.ApiJson
import io.github.rldona.openlibrary.network.SyncSnapshot
import io.github.rldona.openlibrary.sync.CoverChanges
import io.github.rldona.openlibrary.sync.CoverStore
import io.github.rldona.openlibrary.sync.LocalWrites
import io.github.rldona.openlibrary.sync.SyncRepository
import io.github.rldona.openlibrary.sync.SyncStatus
import io.github.rldona.openlibrary.sync.imageSize
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.GraphicsMode

/** Changing a book's cover for one found on the Internet, and putting the old one back. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class CoverChangesTest {
    private val new = "cd".repeat(32)
    private val oldThumb = byteArrayOf(1, 2, 3)
    private val newThumb = byteArrayOf(4, 5, 6)
    private lateinit var server: MockWebServer
    private lateinit var db: AppDatabase
    private lateinit var covers: CoverStore
    private lateinit var sessions: MemorySessions
    private lateinit var changes: CoverChanges

    private fun json(text: String, code: Int = 200) =
        MockResponse.Builder().code(code).addHeader("content-type", "application/json").body(text).build()

    private fun picture(bytes: ByteArray) =
        MockResponse.Builder().code(200).addHeader("content-type", "image/jpeg").body(Buffer().write(bytes)).build()

    private fun asset(id: String) = json("""{"id":"$id","mime":"image/jpeg","width":800,"height":1200,"bytes":9}""", 201)

    @Before
    fun setUp(): Unit = runBlocking {
        server = MockWebServer()
        server.start()
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        db = Room.inMemoryDatabaseBuilder(ctx, AppDatabase::class.java).allowMainThreadQueries().build()
        covers = CoverStore(File(ctx.cacheDir, "covers-change").apply { deleteRecursively() })
        sessions = MemorySessions(DeviceSession(server.url("/").toString(), "dev-1", "Pixel", "secret-token"))
        val api = { u: String, t: String? -> ApiClient(u, t) }
        changes = CoverChanges(db, sessions, covers, LocalWrites(db), api)
        val snapshot = SyncSnapshot(
            epoch = "epoch-1", cursor = 10, serverTime = T,
            works = listOf(work("w1", "Fortunata y Jacinta", listOf("Benito Pérez Galdós"))),
            editions = listOf(edition("e1", "w1", cover = COVER), edition("e2", "w1")),
            copies = listOf(copy("c1", "e1", null)),
            locations = emptyList(), readings = emptyList(), wishes = emptyList(), quotes = emptyList(),
        )
        server.enqueue(json(ApiJson.encodeToString(SyncSnapshot.serializer(), snapshot)))
        server.enqueue(picture(oldThumb))
        assertEquals(SyncStatus.Idle, SyncRepository(db, sessions, covers, apiFor = api, now = { 1_000L }).sync())
        repeat(2) { server.takeRequest() }
    }

    @After
    fun tearDown() {
        db.close()
        server.close()
    }

    private suspend fun coverOf(id: String) = db.catalog().editionById(id)!!.coverAssetId

    private suspend fun sentCovers() =
        db.outbox().allPending().map { ApiJson.parseToJsonElement(it.payload).jsonObject["patch"]!!.jsonObject["fields"]!!.jsonObject["coverAssetId"] }

    @Test
    fun theChosenCoverIsCopiedToTheServerAndThePhone() = runBlocking {
        server.enqueue(asset(new))
        server.enqueue(picture(newThumb))
        assertEquals(new, changes.download("https://covers.example/1-L.jpg"))
        assertEquals("/api/v1/assets/fetch", server.takeRequest().url.encodedPath)
        assertEquals("/api/v1/assets/$new", server.takeRequest().url.encodedPath)
        assertArrayEquals(newThumb, covers.file(new).readBytes())
        // Nothing has changed in the library yet.
        assertEquals(COVER, coverOf("e1"))

        // A picture already on the phone is not downloaded again.
        server.enqueue(asset(new))
        changes.download("https://covers.example/1-L.jpg")
        assertEquals(4, server.requestCount - 1)
    }

    @Test
    fun undoPutsThePreviousCoverBackEvenIfTheSyncDeletedItsFile() = runBlocking {
        val change = changes.change("e1", new)!!
        assertEquals(new, coverOf("e1"))
        covers.retainOnly(setOf(new))
        assertFalse(covers.has(COVER))

        changes.undo(change)
        assertEquals(COVER, coverOf("e1"))
        assertArrayEquals(oldThumb, covers.file(COVER).readBytes())
        assertEquals(listOf(JsonPrimitive(new), JsonPrimitive(COVER)), sentCovers())
    }

    @Test
    fun undoOnABookThatHadNoCoverLeavesItWithoutOne() = runBlocking {
        val change = changes.change("e2", new)!!
        assertNull(change.previousId)
        changes.undo(change)
        assertNull(coverOf("e2"))
        assertEquals(listOf(JsonPrimitive(new), JsonNull), sentCovers())
    }

    @Test
    fun undoDoesNotTouchACoverChangedAgain() = runBlocking {
        val change = changes.change("e1", new)!!
        val newer = "ef".repeat(32)
        changes.change("e1", newer)
        changes.undo(change)
        assertEquals(newer, coverOf("e1"))
    }

    @Test
    fun theSameCoverOrAMissingBookChangeNothing() = runBlocking {
        assertNull(changes.change("e1", COVER))
        assertNull(changes.change("gone", new))
        assertTrue(db.outbox().allPending().isEmpty())
    }

    @Test
    fun withoutConnectionOrWithAServerErrorNothingChanges() = runBlocking {
        server.enqueue(json("""{"status":502,"code":"cover-unavailable","title":"No","detail":"La portada no está disponible."}""", 502))
        val e = assertThrows(ApiException::class.java) { runBlocking { changes.download("https://covers.example/x.jpg") } }
        assertEquals("La portada no está disponible.", e.message)
        sessions.clear()
        assertThrows(IOException::class.java) { runBlocking { changes.search(CoverSearchQuery(q = "x")) } }
        assertNull(changes.full(new))
        assertTrue(db.outbox().allPending().isEmpty())
    }

    @Test
    fun theFullSizeCoverIsDownloadedOnce() = runBlocking {
        server.enqueue(picture(newThumb))
        assertArrayEquals(newThumb, changes.full(COVER)!!.readBytes())
        assertEquals("size=full", server.takeRequest().url.encodedQuery)
        changes.full(COVER)
        assertEquals(3, server.requestCount)
    }

    @Test
    fun theWidthOfACoverIsReadFromItsFile() {
        val jpeg = ByteArrayOutputStream().also { Bitmap.createBitmap(128, 190, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.JPEG, 80, it) }
        assertNull(covers.width(new))
        covers.put(new, jpeg.toByteArray())
        assertEquals(128, covers.width(new))
        assertEquals(128 to 190, imageSize(covers.file(new)))
        // Not a picture.
        assertNull(covers.width(COVER))
    }
}
