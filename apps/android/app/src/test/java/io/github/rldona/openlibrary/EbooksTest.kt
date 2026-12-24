package io.github.rldona.openlibrary

import io.github.rldona.openlibrary.core.ebookAuthors
import io.github.rldona.openlibrary.core.ebookKinds
import io.github.rldona.openlibrary.core.fmtSize
import io.github.rldona.openlibrary.core.shapeEbooks
import io.github.rldona.openlibrary.data.EbookEntity
import io.github.rldona.openlibrary.data.LibrarySort
import io.github.rldona.openlibrary.network.EbookFormat
import io.github.rldona.openlibrary.ui.ebooks.draftOf
import io.github.rldona.openlibrary.ui.ebooks.ebookChanges
import java.util.Locale
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The digital side of the library: search, filters, order and what the form sends. */
class EbooksTest {
    private fun book(id: String, title: String, authors: List<String> = emptyList(), kinds: List<String> = listOf("ebook"), added: String = T, series: String? = null) =
        EbookEntity(
            id, 1, title, null, authors, series, 2.0, "Cátedra", 1917, "es", "9788437604947", COVER, emptyList(),
            kinds.map { EbookFormat("x", it, 1, 1, null) }, "", added, T, T,
        )

    private val books = listOf(
        book("a", "Ángeles y demonios", listOf("Dan Brown"), added = "2026-01-02"),
        book("b", "¿Sueñan los androides?", listOf("Philip K. Dick"), listOf("ebook", "audiobook"), added = "2026-01-03"),
        book("c", "Zalacaín", added = "2026-01-01"),
        book("d", "Dune", listOf("Frank Herbert", "dan brown"), listOf("pdf"), added = "2026-01-04", series = "Crónicas"),
    )

    private fun ids(q: String = "", kind: String? = null, author: String? = null, sort: LibrarySort = LibrarySort.Title) =
        shapeEbooks(books, q, kind, author, sort).joinToString("") { it.id }

    @Test
    fun searchMatchesTheStartOfEveryWordWithoutAccents() {
        assertEquals("a", ids("angeles brown"))
        assertEquals("b", ids("suen dick"))
        assertEquals("d", ids("cronicas"))
        assertEquals("", ids("ngeles"))
        assertEquals(4, ids("  ").length)
    }

    @Test
    fun filtersByKindAndAuthor() {
        assertEquals("b", ids(kind = "audiobook"))
        assertEquals("ad", ids(author = "Dan Brown"))
        assertEquals(listOf("ebook" to 3, "pdf" to 1, "audiobook" to 1), ebookKinds(books))
        assertEquals(listOf("Dan Brown" to 2, "Frank Herbert" to 1, "Philip K. Dick" to 1), ebookAuthors(books))
    }

    @Test
    fun favoritesAloneAndWithTheOtherFilters() {
        val marked = books.map { it.copy(favorite = it.id in "ab") }
        val ids = { q: String, kind: String? -> shapeEbooks(marked, q, kind, null, LibrarySort.Title, favorites = true).joinToString("") { it.id } }
        assertEquals("ab", ids("", null))
        assertEquals("b", ids("", "audiobook"))
        assertEquals("a", ids("brown", null))
    }

    @Test
    fun sortsIgnoringOpeningMarksAndLeavesUnknownAuthorsLast() {
        assertEquals("adbc", ids())
        assertEquals("adbc", ids(sort = LibrarySort.Author))
        assertEquals("dbac", ids(sort = LibrarySort.Added))
    }

    @Test
    fun sizesReadLikeOnTheWeb() {
        assertEquals("889.7 kB", fmtSize(889_700, Locale.ENGLISH))
        assertEquals("342,8 MB", fmtSize(342_800_000, Locale("es")))
    }

    @Test
    fun theFormSendsOnlyWhatChanged() {
        val b = books[0]
        val d = draftOf(b)
        assertTrue(ebookChanges(b, d).isEmpty())
        // The same ISBN written with hyphens, and spaces around a text, are not changes.
        assertTrue(ebookChanges(b, d.copy(isbn = "978-84-376-0494-7", publisher = " Cátedra ")).isEmpty())
        val sent = ebookChanges(b, d.copy(authors = "Dan Brown; Otra", year = "", seriesIndex = "2,5", publisher = ""))
        assertEquals(setOf("authors", "publishedYear", "seriesIndex", "publisher"), sent.keys)
        assertEquals(2, sent["authors"]!!.jsonArray.size)
        assertEquals(JsonNull, sent["publishedYear"])
        assertEquals(JsonNull, sent["publisher"])
        assertEquals(JsonPrimitive(2.5), sent["seriesIndex"])
    }

    @Test
    fun theFormAsksForATitleAndValidNumbers() {
        val d = draftOf(books[0])
        assertTrue(d.valid)
        assertFalse(d.copy(title = " ").valid)
        assertFalse(d.copy(isbn = "123").valid)
        assertTrue(d.copy(isbn = "").valid)
        assertFalse(d.copy(seriesIndex = "dos").valid)
    }
}
