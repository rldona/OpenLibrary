package io.github.rldona.openlibrary

import io.github.rldona.openlibrary.core.CoverSearchQuery
import io.github.rldona.openlibrary.network.ApiClient
import java.io.File
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

/** Paths, methods and bodies of the capture calls, answered with the server's own fixtures. */
class ApiClientTest {
    private val server = MockWebServer()
    private lateinit var api: ApiClient
    private fun fixture(name: String) = File("../../../packages/contracts/fixtures/$name").readText()
    private fun ok(body: String) = MockResponse.Builder().code(200).addHeader("content-type", "application/json").body(body).build()

    @Before
    fun setUp() {
        server.start()
        api = ApiClient(server.url("/").toString(), "t", language = { "es" })
    }

    @After
    fun tearDown() = server.close()

    @Test
    fun lookupUsesTheIsbnInThePath() = runBlocking {
        server.enqueue(ok(fixture("lookup.json")))
        val r = api.lookup("9788432221477")
        assertEquals("/api/v1/lookup/isbn/9788432221477", server.takeRequest().url.encodedPath)
        assertEquals("Rosa Montero", r.proposal!!.authors.single())
    }

    @Test
    fun metadataSearchSendsTheCoverTextAndDecodesCandidates() = runBlocking {
        server.enqueue(ok(fixture("search.json")))
        val r = api.search("¿Existe la suerte?", "Taleb")
        val request = server.takeRequest()
        assertEquals("/api/v1/lookup/search", request.url.encodedPath)
        assertEquals("¿Existe la suerte?", request.url.queryParameter("title"))
        assertEquals("Taleb", request.url.queryParameter("author"))
        assertEquals("Existe la suerte", r.candidates.first().title)
        assertEquals(listOf("Nassim Nicholas Taleb"), r.candidates.first().authors)
        assertEquals("9788432221477", r.candidates.first().isbn13)
        assertEquals(false, r.candidates.first().owned)
    }

    @Test
    fun metadataSearchOmitsAnAbsentAuthor() = runBlocking {
        server.enqueue(ok(fixture("search.json")))
        api.search("Taleb", null)
        val request = server.takeRequest()
        assertEquals(setOf("title"), request.url.queryParameterNames)
    }

    @Test
    fun coverSearchSendsOnlyWhatIsKnownAndDecodesTheCovers() = runBlocking {
        server.enqueue(ok(fixture("covers.json")))
        server.enqueue(ok(fixture("covers.json")))
        val r = api.covers(CoverSearchQuery(title = "¿Existe la suerte?", author = "Taleb", isbn = "9788432221477", language = "es"))
        val book = server.takeRequest().url
        assertEquals("/api/v1/lookup/covers", book.encodedPath)
        assertEquals(setOf("title", "author", "isbn", "language"), book.queryParameterNames)
        assertEquals("¿Existe la suerte?", book.queryParameter("title"))
        assertEquals(listOf("Open Library", "Google Books", "Apple Books", "Open Library"), r.candidates.map { it.source })
        assertEquals(true, r.candidates.single { it.source == "Apple Books" }.ebook)

        api.covers(CoverSearchQuery(q = "taleb suerte"))
        assertEquals("q=taleb%20suerte", server.takeRequest().url.encodedQuery)
    }

    @Test
    fun coversAreUploadedAsJpegOrFetchedByUrl() = runBlocking {
        server.enqueue(ok(fixture("asset.json")))
        server.enqueue(ok(fixture("asset.json")))
        api.uploadAsset(byteArrayOf(1, 2, 3))
        val upload = server.takeRequest()
        assertEquals("POST /api/v1/assets image/jpeg", "${upload.method} ${upload.url.encodedPath} ${upload.headers["Content-Type"]}")
        api.fetchAsset("https://covers.openlibrary.org/b/id/1-L.jpg")
        val fetch = server.takeRequest()
        assertEquals("/api/v1/assets/fetch", fetch.url.encodedPath)
        assertEquals("""{"url":"https://covers.openlibrary.org/b/id/1-L.jpg"}""", fetch.body!!.utf8())
    }
}
