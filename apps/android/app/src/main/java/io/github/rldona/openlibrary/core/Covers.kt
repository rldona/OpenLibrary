package io.github.rldona.openlibrary.core

import io.github.rldona.openlibrary.data.LibraryRow
import io.github.rldona.openlibrary.network.CoverCandidate

/*
 * Looking for another cover of a book: what is asked, how the answers are shown and which books of the
 * library need one. The same rules as the web (components/coverSearch.tsx, pages/Covers.tsx).
 */

/** Covers narrower than this look blurry at full size (contracts' SMALL_COVER_WIDTH). */
const val SMALL_COVER_WIDTH = 250

/** Some providers answer with a tiny blank picture instead of "there is none". */
const val MIN_COVER_SIDE = 20

/** The server's limit for each text it searches. */
const val MAX_COVER_QUERY = 200

/** The book a cover is looked for: one of the library, or what is typed in the book form. */
data class CoverBook(val title: String, val authors: List<String>, val isbn13: String?, val language: String?) {
    /** What the search box starts with: title and first author, or the ISBN of a book without a title yet. */
    val ownText: String
        get() = listOf(title.trim(), authors.firstOrNull().orEmpty()).filter { it.isNotBlank() }.joinToString(" ")
            .ifEmpty { isbn13.orEmpty() }.take(MAX_COVER_QUERY)
}

/** `GET /lookup/covers`: the book's own data, or [q] (words or an ISBN), which wins. */
data class CoverSearchQuery(
    val q: String? = null,
    val title: String? = null,
    val author: String? = null,
    val isbn: String? = null,
    val language: String? = null,
)

/** Left as it was (or emptied), the box searches with all the book's data; changed, with what it says. */
fun coverQuery(book: CoverBook, typed: String): CoverSearchQuery {
    val text = typed.trim()
    val language = book.language?.ifBlank { null }
    if (text.isNotEmpty() && text != book.ownText) return CoverSearchQuery(q = text.take(MAX_COVER_QUERY), language = language)
    return CoverSearchQuery(
        title = book.title.trim().take(MAX_COVER_QUERY).ifEmpty { null },
        author = book.authors.firstOrNull()?.take(MAX_COVER_QUERY),
        isbn = book.isbn13,
        language = language,
    )
}

/** The covers of the book's own edition (same ISBN), and the rest; each picture once. */
fun splitCovers(covers: List<CoverCandidate>, isbn13: String?): Pair<List<CoverCandidate>, List<CoverCandidate>> =
    covers.distinctBy { it.url }.partition { isbn13 != null && it.isbn13 == isbn13 }

/** "Google Books" from "Google Books: HTTP 503", each provider once. */
fun failedProviders(errors: List<String>): List<String> = errors.map { it.substringBefore(':') }.distinct()

/** Which books the "Covers" page lists. */
enum class CoverFilter { None, Small, All }

/** [widthOf]: the width in pixels of a cover on the phone, null while it has not been downloaded. */
fun filterByCover(rows: List<LibraryRow>, filter: CoverFilter, widthOf: (String) -> Int?): List<LibraryRow> =
    when (filter) {
        CoverFilter.None -> rows.filter { it.coverAssetId == null }
        CoverFilter.Small -> rows.filter { r -> r.coverAssetId?.let(widthOf)?.let { it < SMALL_COVER_WIDTH } == true }
        CoverFilter.All -> rows
    }
