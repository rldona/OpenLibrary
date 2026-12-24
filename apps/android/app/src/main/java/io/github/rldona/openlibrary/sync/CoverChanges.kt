package io.github.rldona.openlibrary.sync

import io.github.rldona.openlibrary.core.CoverSearchQuery
import io.github.rldona.openlibrary.data.AppDatabase
import io.github.rldona.openlibrary.data.SessionStore
import io.github.rldona.openlibrary.network.ApiClient
import io.github.rldona.openlibrary.network.CoverSearchResult
import java.io.File
import java.io.IOException
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** A cover just changed, with what "Undo" needs: the previous one and its picture, which the sync may delete. */
class CoverChange(val editionId: String, val coverId: String, val previousId: String?, val previousThumb: ByteArray?)

/**
 * Another cover for a book, found on the Internet. Searching and copying the picture need the server (they
 * throw an IOException or an ApiException); pointing the edition to it is an ordinary edit, sent by the sync.
 */
class CoverChanges(
    private val db: AppDatabase,
    private val sessions: SessionStore,
    private val covers: CoverStore,
    private val writes: LocalWrites,
    private val apiFor: (url: String, token: String?) -> ApiClient,
) {
    private suspend fun api(): ApiClient =
        sessions.current()?.let { apiFor(it.serverUrl, it.token) } ?: throw IOException("Not connected")

    suspend fun search(query: CoverSearchQuery): CoverSearchResult = api().covers(query)

    /** Copies a provider's cover to the server and its thumbnail to the phone; returns its id. */
    suspend fun download(url: String): String {
        val api = api()
        val id = api.fetchAsset(url).id
        if (!covers.has(id)) covers.put(id, api.asset(id))
        return id
    }

    /** The full-size file of a cover, downloaded the first time; null offline or if it is not uploaded yet. */
    suspend fun full(id: String): File? {
        val file = covers.fullFile(id)
        if (!file.exists()) runCatching { covers.putFull(id, api().asset(id, size = "full")) }
        return file.takeIf { it.exists() }
    }

    /** Null when there is nothing to change: the edition is gone or already has that cover. */
    suspend fun change(editionId: String, coverId: String): CoverChange? {
        val edition = db.catalog().editionById(editionId) ?: return null
        val previous = edition.coverAssetId
        if (previous == coverId) return null
        val thumb = previous?.let(covers::file)?.takeIf { it.exists() }?.readBytes()
        writes.editEdition(edition, cover(coverId))
        return CoverChange(editionId, coverId, previous, thumb)
    }

    /** Puts the previous cover back, unless it has been changed again since. The server never deletes covers. */
    suspend fun undo(change: CoverChange) {
        val edition = db.catalog().editionById(change.editionId)?.takeIf { it.coverAssetId == change.coverId } ?: return
        if (change.previousId != null && change.previousThumb != null) covers.put(change.previousId, change.previousThumb)
        writes.editEdition(edition, cover(change.previousId))
    }

    private fun cover(id: String?) = JsonObject(mapOf("coverAssetId" to (id?.let(::JsonPrimitive) ?: JsonNull)))
}
