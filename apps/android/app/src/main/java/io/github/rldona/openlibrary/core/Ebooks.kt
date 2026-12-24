package io.github.rldona.openlibrary.core

import io.github.rldona.openlibrary.data.EbookEntity
import io.github.rldona.openlibrary.data.LibrarySort
import java.text.NumberFormat
import java.util.Locale

/** The kinds of ebook in the order they are shown, as EBOOK_KINDS in packages/contracts. */
val EBOOK_KINDS = listOf("ebook", "pdf", "audiobook", "comic")

private val WORD = Regex("[\\p{L}\\p{N}]+")
private val LEADING_MARKS = Regex("^[^\\p{L}\\p{N}]+")

internal fun words(s: String) = WORD.findAll(fold(s)).map { it.value }.toList()

/** Without the opening "¿" or "«", which would sort before the letters. */
private fun titleKey(b: EbookEntity) = fold(b.title).let { t -> t.replace(LEADING_MARKS, "").ifEmpty { t } }

/** By the name as written, like the library. */
private fun authorKey(b: EbookEntity) = fold(b.authors.firstOrNull().orEmpty())

/**
 * The ebooks to show. Every word of [query] must start a word of the title, subtitle, series or authors, as on
 * the server; books without an author go last when sorting by author.
 */
fun shapeEbooks(
    books: List<EbookEntity>,
    query: String,
    kind: String?,
    author: String?,
    sort: LibrarySort,
    favorites: Boolean = false,
): List<EbookEntity> {
    val terms = words(query)
    val by = author?.let(::fold)
    val kept = books.filter { b ->
        (!favorites || b.favorite) &&
            (kind == null || b.formats.any { it.kind == kind }) &&
            (by == null || b.authors.any { fold(it) == by }) &&
            (terms.isEmpty() || words(listOfNotNull(b.title, b.subtitle, b.series).plus(b.authors).joinToString(" ")).let { w -> terms.all { t -> w.any { it.startsWith(t) } } })
    }.map { it to titleKey(it) }
    return when (sort) {
        LibrarySort.Title -> kept.sortedBy { it.second }
        LibrarySort.Author -> kept.sortedWith(compareBy({ it.first.authors.isEmpty() }, { authorKey(it.first) }, { it.second }))
        LibrarySort.Added -> kept.sortedWith(compareByDescending<Pair<EbookEntity, String>> { it.first.addedAt }.thenBy { it.second })
    }.map { it.first }
}

/** The kinds there are, with how many books have each. */
fun ebookKinds(books: List<EbookEntity>): List<Pair<String, Int>> =
    EBOOK_KINDS.map { k -> k to books.count { b -> b.formats.any { it.kind == k } } }.filter { it.second > 0 }

/** Every author with how many books, alphabetically; the same name with other accents or case counts once. */
fun ebookAuthors(books: List<EbookEntity>): List<Pair<String, Int>> =
    books.flatMap { b -> b.authors.distinctBy(::fold) }.groupBy(::fold).toSortedMap().values.map { it.first() to it.size }

/** "889.7 kB", "342.8 MB", as on the web. */
fun fmtSize(bytes: Long, locale: Locale = Locale.getDefault()): String {
    val (unit, size) = when {
        bytes >= 1_000_000_000 -> "GB" to 1e9
        bytes >= 1_000_000 -> "MB" to 1e6
        else -> "kB" to 1e3
    }
    return NumberFormat.getNumberInstance(locale).apply { maximumFractionDigits = 1 }.format(bytes / size) + " " + unit
}
