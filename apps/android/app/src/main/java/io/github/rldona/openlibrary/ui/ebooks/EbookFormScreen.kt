package io.github.rldona.openlibrary.ui.ebooks

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.PhotoCamera
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.rldona.openlibrary.AppContainer
import io.github.rldona.openlibrary.R
import io.github.rldona.openlibrary.core.IsbnResult
import io.github.rldona.openlibrary.core.normalizeIsbn
import io.github.rldona.openlibrary.core.str
import io.github.rldona.openlibrary.data.EbookEntity
import io.github.rldona.openlibrary.ui.book.LanguageField
import io.github.rldona.openlibrary.ui.capture.isbnReasonLabel
import io.github.rldona.openlibrary.ui.components.BackScaffold
import io.github.rldona.openlibrary.ui.components.BookHeader
import io.github.rldona.openlibrary.ui.components.ChipsField
import io.github.rldona.openlibrary.ui.components.CoverSlot
import io.github.rldona.openlibrary.ui.components.DestructiveDialog
import io.github.rldona.openlibrary.ui.components.FieldLabel
import io.github.rldona.openlibrary.ui.components.LabeledField
import io.github.rldona.openlibrary.ui.components.readableWidth
import io.github.rldona.openlibrary.ui.components.splitChips
import io.github.rldona.openlibrary.ui.components.withDraft
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** What the form holds, as typed. */
data class EbookDraft(
    val title: String = "",
    val subtitle: String = "",
    val authors: String = "",
    val publisher: String = "",
    val year: String = "",
    val language: String = "",
    val isbn: String = "",
    val series: String = "",
    val seriesIndex: String = "",
    val coverId: String? = null,
) {
    /** The reason the ISBN is not valid; an empty one is. */
    val isbnError get() = if (isbn.isBlank()) null else (normalizeIsbn(isbn) as? IsbnResult.Invalid)?.reason
    val index get() = seriesIndex.trim().replace(',', '.').toDoubleOrNull()
    val indexWrong get() = seriesIndex.isNotBlank() && index?.let { it in 0.0..100_000.0 } != true
    val valid get() = title.isNotBlank() && isbnError == null && !indexWrong
}

fun draftOf(b: EbookEntity) =
    EbookDraft(
        b.title, b.subtitle.orEmpty(), b.authors.joinToString("; "), b.publisher.orEmpty(), b.publishedYear?.toString().orEmpty(),
        b.language.orEmpty(), b.isbn13.orEmpty(), b.series.orEmpty(), b.seriesIndex?.let(::fmtIndex).orEmpty(), b.coverAssetId,
    )

/**
 * Only the fields of [d] that differ from the book as the form opened: each one sent becomes a correction
 * that the files never overwrite, so an untouched field must not travel.
 */
fun ebookChanges(b: EbookEntity, d: EbookDraft): JsonObject {
    fun text(s: String?): JsonElement = s?.trim()?.ifEmpty { null }?.let(::JsonPrimitive) ?: JsonNull
    val was = draftOf(b)
    val authors = splitChips(d.authors)
    return JsonObject(
        buildMap {
            if (d.title.trim() != was.title) put("title", text(d.title))
            if (d.subtitle.trim() != was.subtitle) put("subtitle", text(d.subtitle))
            if (authors != b.authors) put("authors", JsonArray(authors.map(::JsonPrimitive)))
            if (d.publisher.trim() != was.publisher) put("publisher", text(d.publisher))
            if (d.year != was.year) put("publishedYear", d.year.toIntOrNull()?.let(::JsonPrimitive) ?: JsonNull)
            if (d.language.trim() != was.language) put("language", text(d.language))
            val isbn = (normalizeIsbn(d.isbn) as? IsbnResult.Ok)?.isbn13
            if (isbn != b.isbn13) put("isbn13", text(isbn))
            if (d.series.trim() != was.series) put("series", text(d.series))
            if (d.index != b.seriesIndex) put("seriesIndex", d.index?.let(::JsonPrimitive) ?: JsonNull)
            if (d.coverId != b.coverAssetId) put(COVER_FIELD, text(d.coverId))
        },
    )
}

class EbookFormViewModel(private val c: AppContainer, id: String) : ViewModel() {
    val covers = c.covers
    var draft by mutableStateOf(EbookDraft())
    /** An author typed and not confirmed yet: saved too. */
    var authorDraft by mutableStateOf("")
    var authorSuggestions by mutableStateOf<List<String>>(emptyList())
        private set
    private var book by mutableStateOf<EbookEntity?>(null)
    /** Shown once "Save" was pressed with something wrong. */
    var showErrors by mutableStateOf(false)
        private set
    private var saving = false

    private val full get() = draft.copy(authors = withDraft(draft.authors, authorDraft))
    val ready get() = book != null
    val dirty get() = book?.let { full != draftOf(it) } == true

    init {
        viewModelScope.launch {
            c.db.ebooks().byId(id)?.let {
                // A photo may have come back from the camera before this.
                draft = draftOf(it).let { d -> if (draft.coverId != null) d.copy(coverId = draft.coverId) else d }
                book = it
            }
            authorSuggestions = c.db.ebooks().all().first().flatMap { it.authors }.distinct().sorted()
        }
    }

    fun photo(assetId: String) {
        draft = draft.copy(coverId = assetId)
    }

    fun save(onSaved: () -> Unit) {
        val b = book ?: return
        if (saving) return
        val d = full
        if (!d.valid) {
            showErrors = true
            return
        }
        saving = true
        viewModelScope.launch {
            val fields = ebookChanges(b, d)
            // The only new cover here is a photo of this phone, which has to be uploaded first.
            if (fields.isNotEmpty()) c.writes.editEbook(b, fields, coverPhoto = d.coverId.takeIf { COVER_FIELD in fields })
            onSaved()
        }
    }
}

/** Corrects an ebook. What is changed here stays, whatever the files in Drive say. */
@Composable
fun EbookFormScreen(vm: EbookFormViewModel, onPhoto: () -> Unit, onGallery: () -> Unit, onClose: () -> Unit) {
    var confirmDiscard by remember { mutableStateOf(false) }
    BackHandler(enabled = vm.dirty) { confirmDiscard = true }
    val d = vm.draft
    val set = { next: EbookDraft -> vm.draft = next }

    BackScaffold(
        stringResource(R.string.form_editTitle),
        onBack = { if (vm.dirty) confirmDiscard = true else onClose() },
        close = true,
        actions = {
            Button(onClick = { vm.save(onClose) }, enabled = vm.ready, modifier = Modifier.padding(end = 8.dp).testTag("save")) {
                Text(stringResource(R.string.common_save))
            }
        },
    ) { inner ->
        Column(
            Modifier.fillMaxSize().padding(inner).imePadding().verticalScroll(rememberScrollState()).readableWidth().padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(20.dp),
        ) {
            BookHeader(cover = { CoverMenu(vm, onPhoto, onGallery) }) {
                LabeledField(stringResource(R.string.book_title), d.title, { set(d.copy(title = it)) }, Modifier.testTag("title"), error = vm.showErrors && d.title.isBlank())
                ErrorText(stringResource(R.string.validation_titleRequired).takeIf { vm.showErrors && d.title.isBlank() })
                LabeledField(stringResource(R.string.book_subtitle), d.subtitle, { set(d.copy(subtitle = it)) })
            }
            ChipsField(
                stringResource(R.string.book_authors), d.authors, vm.authorDraft, { vm.authorDraft = it }, vm.authorSuggestions,
                stringResource(R.string.form_authorsPlaceholder), { set(d.copy(authors = it)) },
            )
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                LabeledField(stringResource(R.string.book_publisher), d.publisher, { set(d.copy(publisher = it)) }, Modifier.weight(2f))
                LabeledField(stringResource(R.string.book_year), d.year, { set(d.copy(year = it.filter(Char::isDigit).take(4))) }, Modifier.weight(1f), number = true)
            }
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                FieldLabel(stringResource(R.string.book_language))
                LanguageField(d.language, { set(d.copy(language = it)) }, Modifier.fillMaxWidth(), floatingLabel = false)
            }
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                val wrong = d.isbnError.takeIf { vm.showErrors }
                LabeledField(stringResource(R.string.capture_isbn), d.isbn, { set(d.copy(isbn = it)) }, Modifier.testTag("isbn"), error = wrong != null, number = true)
                ErrorText(wrong?.let { str(R.string.form_isbnInvalid, "reason" to stringResource(isbnReasonLabel(it))) })
            }
            LabeledField(stringResource(R.string.book_series), d.series, { set(d.copy(series = it)) })
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                val wrong = vm.showErrors && d.indexWrong
                LabeledField(stringResource(R.string.ebooks_seriesIndex), d.seriesIndex, { set(d.copy(seriesIndex = it)) }, error = wrong, number = true)
                ErrorText(stringResource(R.string.ebooks_seriesIndexInvalid).takeIf { wrong })
            }
            Text(stringResource(R.string.ebooks_editHint), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    if (confirmDiscard) {
        DestructiveDialog(
            title = stringResource(R.string.form_discardTitle),
            text = stringResource(R.string.form_discardText),
            confirm = stringResource(R.string.form_discard),
            onConfirm = { confirmDiscard = false; onClose() },
            onDismiss = { confirmDiscard = false },
            dismiss = stringResource(R.string.form_keepEditing),
        )
    }
}

@Composable
private fun ErrorText(text: String?) {
    if (text != null) Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
}

@Composable
private fun CoverMenu(vm: EbookFormViewModel, onPhoto: () -> Unit, onGallery: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        CoverSlot(vm.covers, vm.draft.coverId, vm.draft.title, splitChips(vm.draft.authors), onClick = { open = true })
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.form_coverCamera)) },
                leadingIcon = { Icon(Icons.Default.PhotoCamera, contentDescription = null) },
                onClick = { open = false; onPhoto() },
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.capture_gallery)) },
                leadingIcon = { Icon(Icons.Default.PhotoLibrary, contentDescription = null) },
                onClick = { open = false; onGallery() },
            )
        }
    }
}
