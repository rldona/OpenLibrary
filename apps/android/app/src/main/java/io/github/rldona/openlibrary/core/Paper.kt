package io.github.rldona.openlibrary.core

import io.github.rldona.openlibrary.data.EbookEntity
import io.github.rldona.openlibrary.data.PaperBook

/**
 * "Also on paper": which books of the library an ebook also is. Calculated, never stored, with the server's rules
 * (apps/server/src/ebooks/paper.ts); both are checked with fixtures/paper-match.json.
 */
class PaperIndex(paper: List<PaperBook>) {
    private class Keys(title: String, subtitle: String?, authors: List<String>) {
        val hasSubtitle = !subtitle.isNullOrEmpty()
        val title = words(title).joinToString(" ")
        /** Many files have the subtitle inside the title. */
        val full = (words(title) + words(subtitle.orEmpty())).joinToString(" ")
        val authors = authors.map(::authorKey)

        /** Two different subtitles tell two books apart (the volumes of a work). */
        fun sameTitle(o: Keys) = full == o.full || ((!hasSubtitle || !o.hasSubtitle) && title == o.title)

        /** The first author of either is an author of the other. */
        fun sameAuthor(o: Keys) = first(authors, o.authors) || first(o.authors, authors)

        private fun first(a: List<String>, b: List<String>) = a.firstOrNull().orEmpty().let { it.isNotEmpty() && it in b }
    }

    private val byIsbn = paper.filter { it.isbn13 != null }.groupBy({ it.isbn13 }, { it.workId })
    private val byTitle = HashMap<String, MutableList<Pair<String, Keys>>>()

    init {
        for (p in paper) {
            val keys = Keys(p.title, p.subtitle, p.authors)
            for (key in setOf(keys.title, keys.full)) if (key.isNotEmpty()) byTitle.getOrPut(key) { mutableListOf() } += p.workId to keys
        }
    }

    /** The works with the ebook's ISBN first, then those with its title and author. */
    fun worksOf(title: String, subtitle: String?, authors: List<String>, isbn13: String?): List<String> {
        val e = Keys(title, subtitle, authors)
        val isbn = isbn13?.let { byIsbn[it] }.orEmpty()
        val same = listOf(e.title, e.full).flatMap { byTitle[it].orEmpty() }.filter { (_, p) -> p.sameTitle(e) && p.sameAuthor(e) }.map { it.first }
        return (isbn.sorted() + same.sorted()).distinct()
    }

    fun worksOf(b: EbookEntity): List<String> = worksOf(b.title, b.subtitle, b.authors, b.isbn13)
}

/** The words of a name in any order, without initials nor what follows in quotes ("Alas «Clarín»"). */
private fun authorKey(name: String): String {
    val cut = name.indexOfAny(charArrayOf('«', '"', '('))
    val all = words(if (cut > 0) name.substring(0, cut) else name)
    return all.filter { it.length > 1 }.ifEmpty { all }.sorted().joinToString(" ")
}
