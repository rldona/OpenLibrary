package io.github.rldona.openlibrary.ui.ebooks

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.annotation.StringRes
import androidx.compose.animation.AnimatedVisibilityScope
import androidx.compose.animation.ExperimentalSharedTransitionApi
import androidx.compose.animation.SharedTransitionScope
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Undo
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.SearchOff
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import io.github.rldona.openlibrary.AppContainer
import io.github.rldona.openlibrary.R
import io.github.rldona.openlibrary.core.PaperIndex
import io.github.rldona.openlibrary.core.fmtDate
import io.github.rldona.openlibrary.core.fmtSize
import io.github.rldona.openlibrary.core.format
import io.github.rldona.openlibrary.core.formatIsbn
import io.github.rldona.openlibrary.core.languageName
import io.github.rldona.openlibrary.core.str
import io.github.rldona.openlibrary.data.EbookEntity
import io.github.rldona.openlibrary.network.EbookFormat
import io.github.rldona.openlibrary.ui.components.BackScaffold
import io.github.rldona.openlibrary.ui.components.Cover
import io.github.rldona.openlibrary.ui.components.EmptyState
import io.github.rldona.openlibrary.ui.components.LoadingState
import io.github.rldona.openlibrary.ui.components.LocalSnackbar
import io.github.rldona.openlibrary.ui.components.readableWidth
import io.github.rldona.openlibrary.ui.detail.NotesDialog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

const val COVER_FIELD = "coverAssetId"

/** One of a kind ("Audiobook"), next to its format. */
@StringRes
private fun kindOneLabel(kind: String): Int =
    when (kind) {
        "pdf" -> R.string.ebooks_kindOne_pdf
        "audiobook" -> R.string.ebooks_kindOne_audiobook
        "comic" -> R.string.ebooks_kindOne_comic
        else -> R.string.ebooks_kindOne_ebook
    }

/** The name of a corrected field ("You corrected: Title"). */
@StringRes
private fun ebookFieldLabel(field: String): Int =
    when (field) {
        "title" -> R.string.book_title
        "subtitle" -> R.string.book_subtitle
        "authors" -> R.string.book_authors
        "publisher" -> R.string.book_publisher
        "publishedYear" -> R.string.book_year
        "language" -> R.string.book_language
        "isbn13" -> R.string.capture_isbn
        "series" -> R.string.book_series
        "seriesIndex" -> R.string.ebooks_seriesIndex
        else -> R.string.form_cover
    }

/** "2" for 2.0, "2.5" as it is. */
fun fmtIndex(i: Double): String = if (i % 1.0 == 0.0) i.toLong().toString() else i.toString()

/** The book once read from the database; [book] is null if it is no longer in the folder. */
data class EbookState(val book: EbookEntity?, /** The work of the library it also is. */ val paper: String? = null)

class EbookViewModel(private val c: AppContainer, id: String) : ViewModel() {
    val covers = c.covers
    val state = combine(c.db.ebooks().one(id), c.db.ebooks().paperBooks().map(::PaperIndex)) { b, paper ->
        EbookState(b, b?.let(paper::worksOf)?.firstOrNull())
    }.flowOn(Dispatchers.Default).stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)

    fun mark(book: EbookEntity, field: String, value: JsonPrimitive) =
        viewModelScope.launch { c.writes.editEbook(book, JsonObject(mapOf(field to value))) }

    /** Undoes hiding (or showing) a book, on the row as it is now. The app's scope: this screen may be gone. */
    fun setHidden(id: String, hidden: Boolean) = c.appScope.launch {
        c.db.ebooks().byId(id)?.let { c.writes.editEbook(it, JsonObject(mapOf("hidden" to JsonPrimitive(hidden)))) }
    }

    fun useFile(book: EbookEntity, fields: List<String>) = viewModelScope.launch { c.writes.useFileData(book, fields) }
}

/** Opens a link of the server's list in Drive (or the browser). Only web addresses. */
private fun openLink(context: Context, link: String): Boolean {
    if (!link.startsWith("https://")) return false
    return try {
        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(link)))
        true
    } catch (_: ActivityNotFoundException) {
        false
    }
}

/** An ebook: cover and names, its files with "Open in Drive", and the rest of its data. */
@OptIn(ExperimentalSharedTransitionApi::class)
@Composable
fun EbookScreen(
    vm: EbookViewModel,
    sharedTransitionScope: SharedTransitionScope,
    animatedVisibilityScope: AnimatedVisibilityScope,
    onBack: () -> Unit,
    onEdit: (String) -> Unit,
    onCover: (assetId: String, title: String) -> Unit,
    /** An author was tapped: the ebooks by them. */
    onAuthor: (String) -> Unit,
    /** The same book on paper. */
    onPaper: (workId: String) -> Unit,
) {
    val state by vm.state.collectAsStateWithLifecycle()
    val book = state?.book
    val context = LocalContext.current
    val snackbar = LocalSnackbar.current
    val openFailed = stringResource(R.string.ebooks_openFailed)
    val filePending = stringResource(R.string.ebooks_fileDataPending)
    val hiddenDone = stringResource(R.string.ebooks_hiddenDone)
    val shownDone = stringResource(R.string.ebooks_shown)
    var menu by remember { mutableStateOf(false) }
    var editingNotes by remember { mutableStateOf(false) }

    BackScaffold(
        "",
        onBack,
        actions = {
            if (book != null) {
                IconButton(onClick = { vm.mark(book, "favorite", JsonPrimitive(!book.favorite)) }) {
                    Icon(
                        if (book.favorite) Icons.Default.Favorite else Icons.Default.FavoriteBorder,
                        contentDescription = stringResource(if (book.favorite) R.string.favorites_remove else R.string.favorites_add),
                        tint = if (book.favorite) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                IconButton(onClick = { onEdit(book.id) }, modifier = Modifier.testTag("editEbook")) {
                    Icon(Icons.Default.Edit, contentDescription = stringResource(R.string.drawer_editBook))
                }
                val data = book.ownerFields - COVER_FIELD
                val cover = book.ownerFields.filter { it == COVER_FIELD }
                Box {
                    IconButton(onClick = { menu = true }) {
                        Icon(Icons.Default.MoreVert, contentDescription = stringResource(R.string.common_more))
                    }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        listOf(data to R.string.ebooks_useFileData, cover to R.string.ebooks_useFileCover).filter { it.first.isNotEmpty() }.forEach { (fields, label) ->
                            DropdownMenuItem(
                                text = { Text(stringResource(label)) },
                                leadingIcon = { Icon(Icons.AutoMirrored.Filled.Undo, contentDescription = null) },
                                onClick = {
                                    menu = false
                                    vm.useFile(book, fields)
                                    snackbar.showMessage(filePending)
                                },
                            )
                        }
                        DropdownMenuItem(
                            text = { Text(stringResource(if (book.hidden) R.string.ebooks_show else R.string.ebooks_hide)) },
                            leadingIcon = { Icon(if (book.hidden) Icons.Default.Visibility else Icons.Default.VisibilityOff, contentDescription = null) },
                            onClick = {
                                menu = false
                                vm.setHidden(book.id, !book.hidden)
                                snackbar.showUndo(
                                    format(if (book.hidden) shownDone else hiddenDone, "title" to book.title),
                                    onUndo = { vm.setHidden(book.id, book.hidden) },
                                    onDismiss = {},
                                )
                                if (!book.hidden) onBack()
                            },
                        )
                    }
                }
            }
        },
    ) { inner ->
        if (book == null) {
            if (state == null) {
                LoadingState(Modifier.padding(inner))
            } else {
                EmptyState(Icons.Default.SearchOff, stringResource(R.string.detail_missing), Modifier.padding(inner), action = stringResource(R.string.detail_back) to onBack)
            }
            return@BackScaffold
        }
        Column(
            Modifier.fillMaxSize().padding(inner).verticalScroll(rememberScrollState()).readableWidth().padding(horizontal = 16.dp).padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(20.dp),
        ) {
            val shared = with(sharedTransitionScope) {
                Modifier.sharedElement(rememberSharedContentState("ebook-${book.id}"), animatedVisibilityScope)
            }
            Header(vm, book, shared, onCover, onAuthor)
            Column {
                SectionTitle(stringResource(R.string.ebooks_formats))
                book.formats.forEachIndexed { i, f ->
                    if (i > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    FormatRow(f) { link -> if (!openLink(context, link)) snackbar.showMessage(openFailed) }
                }
                state?.paper?.let { workId ->
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    LinkRow(stringResource(R.string.ebooks_alsoPaper), stringResource(R.string.ebooks_inLibrary), stringResource(R.string.ebooks_seePaper)) { onPaper(workId) }
                }
            }
            Notes(book.notes) { editingNotes = true }
            Facts(book)
        }
        if (editingNotes) {
            NotesDialog(book.notes, title = stringResource(R.string.ebooks_notes), onDismiss = { editingNotes = false }) {
                editingNotes = false
                if (it != book.notes) vm.mark(book, "notes", JsonPrimitive(it))
            }
        }
    }
}

@Composable
private fun Notes(notes: String, onEdit: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            SectionTitle(stringResource(R.string.ebooks_notes))
            Text(
                notes.ifBlank { stringResource(R.string.ebooks_noNotes) },
                style = MaterialTheme.typography.bodyLarge,
                color = if (notes.isBlank()) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
            )
        }
        IconButton(onClick = onEdit) { Icon(Icons.Default.Edit, contentDescription = stringResource(R.string.reading_editNotes)) }
    }
}

@Composable
private fun SectionTitle(text: String) {
    Text(text, Modifier.padding(bottom = 4.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Header(vm: EbookViewModel, b: EbookEntity, coverModifier: Modifier, onCover: (String, String) -> Unit, onAuthor: (String) -> Unit) {
    Row(horizontalArrangement = Arrangement.spacedBy(20.dp)) {
        val coverId = b.coverAssetId?.takeIf { vm.covers.has(it) }
        Cover(
            vm.covers,
            coverId,
            b.title,
            120.dp,
            if (coverId == null) coverModifier else coverModifier.clickable(onClickLabel = stringResource(R.string.cover_open), role = Role.Button) { onCover(coverId, b.title) },
            authors = b.authors,
        )
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(b.title, style = MaterialTheme.typography.headlineMedium, modifier = Modifier.semantics { heading() })
            b.subtitle?.let { Text(it, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            if (b.authors.isEmpty()) {
                Text(stringResource(R.string.book_unknownAuthor), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            FlowRow {
                b.authors.forEachIndexed { i, author ->
                    Text(
                        if (i < b.authors.lastIndex) "$author," else author,
                        style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.SemiBold),
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.heightIn(min = 32.dp)
                            .clickable(onClickLabel = str(R.string.subject_search, "subject" to author), role = Role.Button) { onAuthor(author) }
                            .padding(end = 6.dp),
                    )
                }
            }
            b.series?.let {
                val index = b.seriesIndex?.let { i -> " #" + fmtIndex(i) }.orEmpty()
                Text(str(R.string.drawer_series, "series" to it + index), style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}

@Composable
private fun FormatRow(f: EbookFormat, onOpen: (String) -> Unit) {
    LinkRow(
        f.format.uppercase(),
        stringResource(kindOneLabel(f.kind)) + " · " + fmtSize(f.size),
        stringResource(R.string.ebooks_open),
        actionLabel = str(R.string.ebooks_openFormat, "format" to f.format.uppercase()),
        onClick = f.link?.let { link -> { onOpen(link) } },
    )
}

/** One of the forms the book is in, with the button that goes to it. */
@Composable
private fun LinkRow(title: String, text: String, action: String, actionLabel: String = action, onClick: (() -> Unit)?) {
    Row(Modifier.fillMaxWidth().heightIn(min = 64.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleSmall)
            Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (onClick != null) {
            FilledTonalButton(onClick = onClick, modifier = Modifier.heightIn(min = 48.dp).semantics { contentDescription = actionLabel }) {
                Text(action)
            }
        }
    }
}

@Composable
private fun Facts(b: EbookEntity) {
    val facts = listOfNotNull(
        b.publisher?.let { R.string.book_publisher to it },
        b.publishedYear?.let { R.string.book_year to it.toString() },
        b.language?.let { R.string.book_language to languageName(it) },
        b.isbn13?.let { R.string.capture_isbn to formatIsbn(it) },
        b.folderPath.ifEmpty { null }?.let { R.string.ebooks_folder to it },
        R.string.ebooks_addedOn to fmtDate(b.addedAt.take(10)),
    )
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        facts.forEach { (label, value) ->
            Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                Text(stringResource(label), Modifier.weight(2f), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(value, Modifier.weight(3f), style = MaterialTheme.typography.bodyLarge)
            }
        }
        if (b.ownerFields.isNotEmpty()) {
            val names = b.ownerFields.map { stringResource(ebookFieldLabel(it)) }.joinToString(", ")
            Text(str(R.string.ebooks_corrected, "fields" to names), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
