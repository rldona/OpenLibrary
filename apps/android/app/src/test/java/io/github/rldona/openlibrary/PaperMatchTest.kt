package io.github.rldona.openlibrary

import io.github.rldona.openlibrary.core.PaperIndex
import io.github.rldona.openlibrary.data.PaperBook
import java.io.File
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The cases the server's test also checks: both must tell the same ebooks are on paper. */
class PaperMatchTest {
    @Serializable private data class Paper(val workId: String, val title: String, val subtitle: String?, val authors: List<String>, val isbn13: String?)

    @Serializable private data class Case(val case: String, val title: String, val subtitle: String?, val authors: List<String>, val isbn13: String?, val expect: List<String>)

    @Serializable private data class Cases(val paper: List<Paper>, val ebooks: List<Case>)

    @Test
    fun matchesTheSameBooksAsTheServer() {
        val text = File("../../../packages/contracts/fixtures/paper-match.json").readText()
        val cases = Json { ignoreUnknownKeys = true }.decodeFromString<Cases>(text)
        val index = PaperIndex(cases.paper.map { PaperBook(it.workId, it.title, it.subtitle, it.authors, it.isbn13) })
        assertTrue(cases.ebooks.isNotEmpty())
        cases.ebooks.forEach { assertEquals(it.case, it.expect, index.worksOf(it.title, it.subtitle, it.authors, it.isbn13)) }
    }
}
