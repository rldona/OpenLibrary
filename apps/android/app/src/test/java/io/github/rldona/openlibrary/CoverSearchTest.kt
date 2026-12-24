package io.github.rldona.openlibrary

import io.github.rldona.openlibrary.core.CoverBook
import io.github.rldona.openlibrary.core.CoverFilter
import io.github.rldona.openlibrary.core.CoverSearchQuery
import io.github.rldona.openlibrary.core.coverQuery
import io.github.rldona.openlibrary.core.failedProviders
import io.github.rldona.openlibrary.core.filterByCover
import io.github.rldona.openlibrary.core.splitCovers
import io.github.rldona.openlibrary.data.LibraryRow
import io.github.rldona.openlibrary.network.CoverCandidate
import org.junit.Assert.assertEquals
import org.junit.Test

/** What is asked when looking for another cover, how the answers are grouped and which books need one. */
class CoverSearchTest {
    private val isbn = "9788432221477"
    private val book = CoverBook("Fortunata y Jacinta", listOf("Benito Pérez Galdós", "Otra persona"), isbn, "es")

    @Test
    fun theBoxStartsWithTitleAndFirstAuthorOrTheIsbn() {
        assertEquals("Fortunata y Jacinta Benito Pérez Galdós", book.ownText)
        assertEquals("Fortunata y Jacinta", book.copy(authors = emptyList()).ownText)
        assertEquals(isbn, CoverBook(" ", emptyList(), isbn, null).ownText)
        assertEquals("", CoverBook("", emptyList(), null, null).ownText)
        assertEquals(200, book.copy(title = "a".repeat(300)).ownText.length)
    }

    @Test
    fun leftAsItWasTheSearchUsesAllTheBooksData() {
        val own = CoverSearchQuery(title = "Fortunata y Jacinta", author = "Benito Pérez Galdós", isbn = isbn, language = "es")
        assertEquals(own, coverQuery(book, book.ownText))
        assertEquals(own, coverQuery(book, "  ${book.ownText} "))
        assertEquals(own, coverQuery(book, ""))
        // A book still without a title: nothing empty is sent.
        assertEquals(CoverSearchQuery(isbn = isbn), coverQuery(CoverBook("", emptyList(), isbn, " "), isbn))
    }

    @Test
    fun otherWordsReplaceTheBooksData() {
        assertEquals(CoverSearchQuery(q = "galdós cátedra", language = "es"), coverQuery(book, " galdós cátedra "))
        assertEquals(200, coverQuery(book, "x".repeat(300)).q!!.length)
    }

    private fun cover(url: String, isbn13: String? = null) =
        CoverCandidate(url, "$url-small", "Google Books", "Fortunata", null, null, null, isbn13, ebook = false)

    @Test
    fun theSameIsbnGoesFirstAndEachPictureOnce() {
        val (same, others) = splitCovers(listOf(cover("a"), cover("b", isbn), cover("a"), cover("c", "9780000000002")), isbn)
        assertEquals(listOf("b"), same.map { it.url })
        assertEquals(listOf("a", "c"), others.map { it.url })
        // Without an ISBN, a cover without one is not "the same edition".
        assertEquals(emptyList<CoverCandidate>(), splitCovers(listOf(cover("a")), null).first)
    }

    @Test
    fun failedProvidersAreNamedOnce() {
        assertEquals(listOf("Google Books", "Open Library"), failedProviders(listOf("Google Books: HTTP 503", "Open Library: timeout: 8 s", "Google Books: HTTP 429")))
    }

    @Test
    fun booksWithoutACoverOrWithASmallOne() {
        fun row(id: String, cover: String?) = LibraryRow(id, "w-$id", id, null, emptyList(), null, null, cover, "complete", 1, T)
        val rows = listOf(row("none", null), row("small", "s"), row("limit", "l"), row("big", "b"), row("pending", "p"))
        // "p" has not been downloaded yet: nothing says it is small.
        val widths = mapOf("s" to 249, "l" to 250, "b" to 400)
        fun ids(f: CoverFilter) = filterByCover(rows, f, widths::get).map { it.editionId }
        assertEquals(listOf("none"), ids(CoverFilter.None))
        assertEquals(listOf("small"), ids(CoverFilter.Small))
        assertEquals(rows.map { it.editionId }, ids(CoverFilter.All))
    }
}
