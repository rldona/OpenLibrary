package io.github.rldona.openlibrary.network

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/*
 * Wire format of the sync API. Mirrors packages/contracts/openapi.yaml; SyncContractTest decodes the
 * server's fixtures strictly, so a field added on either side without the other fails the build.
 */

@Serializable
data class HealthResponse(val status: String, val version: String, val epoch: String, val time: String)

@Serializable
data class DeviceRegisterRequest(
    val password: String,
    val name: String,
    val platform: String = "android",
    /** Required once the library has a passkey; left out of the JSON when null (a default). */
    val recoveryCode: String? = null,
)

@Serializable
data class AuthMethods(val passwordConfigured: Boolean, val passkeys: Boolean)

/** WebAuthn options for one ceremony: `options` is handed to Credential Manager as is. */
@Serializable
data class CeremonyOptions(val ceremonyId: String, val options: JsonObject)

@Serializable
data class PasskeyDeviceVerify(
    val ceremonyId: String,
    val response: JsonObject,
    val name: String,
    val platform: String = "android",
)

@Serializable
data class DeviceRegisterResponse(val deviceId: String, val token: String)

@Serializable
data class SessionInfo(val authenticated: Boolean, val kind: String, val sessionId: String, val expiresAt: String?)

@Serializable
data class Problem(
    val type: String = "",
    val title: String = "",
    val status: Int = 0,
    val code: String? = null,
    val detail: String? = null,
    val retryAfterSeconds: Int? = null,
)

@Serializable
data class SyncWork(
    val id: String,
    val version: Int,
    val createdAt: String,
    val updatedAt: String,
    val title: String,
    val subtitle: String?,
    val authors: List<String>,
    val subjects: List<String>,
    val description: String?,
    val originalTitle: String?,
    val originalLanguage: String?,
    val series: String?,
    val seriesIndex: Double?,
    val favorite: Boolean = false,
)

@Serializable
data class SyncEdition(
    val id: String,
    val version: Int,
    val createdAt: String,
    val updatedAt: String,
    val workId: String,
    val title: String?,
    val subtitle: String?,
    val publisher: String?,
    val publishedYear: Int?,
    val language: String?,
    val pages: Int?,
    val format: String?,
    val isbn13: String?,
    val coverAssetId: String?,
    val metadataStatus: String,
    val metadataSource: String?,
)

@Serializable
data class SyncCopy(
    val id: String,
    val version: Int,
    val createdAt: String,
    val updatedAt: String,
    val editionId: String,
    val code: String,
    val locationId: String?,
    val condition: String,
    val acquiredOn: String?,
    val priceCents: Long?,
    val priceCurrency: String,
    val notes: String,
    val status: String,
    val retiredReason: String?,
    val retiredOn: String?,
)

@Serializable
data class SyncLocation(
    val id: String,
    val version: Int,
    val createdAt: String,
    val updatedAt: String,
    val parentId: String?,
    val name: String,
    val kind: String,
    val sortOrder: Int,
)

@Serializable
data class SyncReading(
    val id: String,
    val version: Int,
    val createdAt: String,
    val updatedAt: String,
    val copyId: String,
    val status: String,
    val startedOn: String?,
    val finishedOn: String?,
    val rating: Double?,
    val notes: String,
)

@Serializable
data class SyncWish(
    val id: String,
    val version: Int,
    val createdAt: String,
    val updatedAt: String,
    val title: String,
    val authors: List<String>,
    val isbn13: String?,
    val workId: String?,
    val priority: String,
    val notes: String,
    val status: String,
    val acquiredCopyId: String?,
    val coverAssetId: String? = null,
)

@Serializable
data class SyncQuote(
    val id: String,
    val version: Int,
    val createdAt: String,
    val updatedAt: String,
    val workId: String,
    val copyId: String?,
    val text: String,
    val page: Int?,
    val note: String,
)

/** One file format of an ebook ("epub", "m4b"…); [link] opens it in Google Drive. */
@Serializable
data class EbookFormat(val format: String, val kind: String, val size: Long, val files: Int, val link: String?)

/** An electronic book of the owner's Drive folder: the server keeps the list, devices only correct it. */
@Serializable
data class SyncEbook(
    val id: String,
    val version: Int,
    val createdAt: String,
    val updatedAt: String,
    val title: String,
    val subtitle: String?,
    val authors: List<String>,
    val series: String?,
    val seriesIndex: Double?,
    val publisher: String?,
    val publishedYear: Int?,
    val language: String?,
    val isbn13: String?,
    val coverAssetId: String?,
    val ownerFields: List<String>,
    val formats: List<EbookFormat>,
    val folderPath: String,
    val addedAt: String,
    val favorite: Boolean = false,
    /** Out of the list; the file stays in Drive. */
    val hidden: Boolean = false,
    val notes: String = "",
)

@Serializable
data class SyncTombstone(val entity: String, val id: String, val version: Int, val deletedAt: String)

@Serializable
data class SyncSnapshot(
    val epoch: String,
    val cursor: Long,
    val serverTime: String,
    val works: List<SyncWork>,
    val editions: List<SyncEdition>,
    val copies: List<SyncCopy>,
    val locations: List<SyncLocation>,
    val readings: List<SyncReading>,
    val wishes: List<SyncWish>,
    val quotes: List<SyncQuote>,
    /** Absent from a server older than the app. */
    val ebooks: List<SyncEbook> = emptyList(),
)

@Serializable
data class SyncPullPage(
    val epoch: String,
    val cursor: Long,
    val hasMore: Boolean,
    val serverTime: String,
    val works: List<SyncWork>,
    val editions: List<SyncEdition>,
    val copies: List<SyncCopy>,
    val locations: List<SyncLocation>,
    val readings: List<SyncReading>,
    val wishes: List<SyncWish>,
    val quotes: List<SyncQuote>,
    val deleted: List<SyncTombstone>,
    val ebooks: List<SyncEbook> = emptyList(),
)

@Serializable
data class SyncPushRequest(val epoch: String, val ops: List<JsonElement>)

@Serializable
data class FieldConflict(val field: String, val current: JsonElement, val yours: JsonElement)

@Serializable
data class SyncOpResult(
    val opId: String,
    val status: String,
    val code: String? = null,
    val message: String? = null,
    val currentVersion: Int? = null,
    val conflicts: List<FieldConflict>? = null,
)

@Serializable
data class SyncPushResponse(val epoch: String, val results: List<SyncOpResult>, val serverTime: String)

@Serializable
data class MetadataProposal(
    val title: String?,
    val subtitle: String?,
    val authors: List<String>,
    val publisher: String?,
    val publishedYear: Int?,
    val language: String?,
    val pages: Int?,
    val subjects: List<String>,
    val description: String?,
    val coverUrl: String?,
)

@Serializable
data class ExistingEdition(val editionId: String, val workId: String, val title: String, val copies: Int)

@Serializable
data class LookupResult(
    val isbn13: String,
    val isbn10: String?,
    val found: Boolean,
    val sources: List<String>,
    val proposal: MetadataProposal?,
    val existing: ExistingEdition?,
    val errors: List<String>,
)

@Serializable
data class MetadataQuery(val title: String?, val author: String?)

@Serializable
data class MetadataCandidate(
    val title: String,
    val subtitle: String?,
    val authors: List<String>,
    val publisher: String?,
    val publishedYear: Int?,
    val language: String?,
    val isbn13: String?,
    val coverUrl: String?,
    val sources: List<String>,
    val owned: Boolean,
)

@Serializable
data class MetadataSearchResult(
    val query: MetadataQuery,
    val candidates: List<MetadataCandidate>,
    val sources: List<String>,
    val errors: List<String>,
)

/** One cover found on the Internet. */
@Serializable
data class CoverCandidate(
    /** The large picture: what [ApiClient.fetchAsset] copies. */
    val url: String,
    /** The same picture, small, for lists. */
    val previewUrl: String,
    val source: String,
    val title: String,
    val publisher: String?,
    val publishedYear: Int?,
    val language: String?,
    val isbn13: String?,
    /** The cover of an ebook, which may not be the printed one. */
    val ebook: Boolean,
)

@Serializable
data class CoverSearchResult(val candidates: List<CoverCandidate>, val sources: List<String>, val errors: List<String>)

@Serializable
data class Asset(val id: String, val mime: String, val width: Int, val height: Int, val bytes: Long)

@Serializable
data class FetchAssetRequest(val url: String)
