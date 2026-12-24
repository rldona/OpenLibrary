package io.github.rldona.openlibrary.ui.cover

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.SearchOff
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.rldona.openlibrary.AppContainer
import io.github.rldona.openlibrary.R
import io.github.rldona.openlibrary.core.CoverBook
import io.github.rldona.openlibrary.core.MAX_COVER_QUERY
import io.github.rldona.openlibrary.core.MIN_COVER_SIDE
import io.github.rldona.openlibrary.core.SMALL_COVER_WIDTH
import io.github.rldona.openlibrary.core.coverQuery
import io.github.rldona.openlibrary.core.failedProviders
import io.github.rldona.openlibrary.core.splitCovers
import io.github.rldona.openlibrary.core.str
import io.github.rldona.openlibrary.network.ApiException
import io.github.rldona.openlibrary.network.CoverCandidate
import io.github.rldona.openlibrary.sync.CoverChange
import io.github.rldona.openlibrary.sync.imageSize
import io.github.rldona.openlibrary.ui.components.BackScaffold
import io.github.rldona.openlibrary.ui.components.BookTitle
import io.github.rldona.openlibrary.ui.components.BusyLabel
import io.github.rldona.openlibrary.ui.components.Cover
import io.github.rldona.openlibrary.ui.components.EmptyState
import io.github.rldona.openlibrary.ui.components.LoadingState
import io.github.rldona.openlibrary.ui.components.NavLayout
import io.github.rldona.openlibrary.ui.components.RemoteCover
import io.github.rldona.openlibrary.ui.components.RemoteImage
import io.github.rldona.openlibrary.ui.components.Spacing
import io.github.rldona.openlibrary.ui.components.navLayoutFor
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerializationException

/** Why a call to the server failed: its own (translated) message, or null when it could not be reached. */
class CoverFailure(val message: String?)

sealed interface CoverSearchState {
    data object Searching : CoverSearchState
    data class Failed(val why: CoverFailure) : CoverSearchState
    /** [failed]: the providers that did not answer, so there may be more covers. */
    data class Found(val covers: List<CoverCandidate>, val failed: List<String>) : CoverSearchState
}

/**
 * Another cover for an edition of the library ([editionId]), or for the book being typed in the form
 * ([form], with the cover it shows now in [formCoverId]): there the choice is only saved with the form.
 */
class ChangeCoverViewModel(
    private val c: AppContainer,
    private val editionId: String?,
    form: CoverBook? = null,
    formCoverId: String? = null,
) : ViewModel() {
    val covers = c.covers
    var book by mutableStateOf(form)
        private set
    /** The edition was deleted on another device. */
    var gone by mutableStateOf(false)
        private set
    var coverId by mutableStateOf(formCoverId)
        private set
    /** The current cover's real size, once the full-size file is here. */
    var size by mutableStateOf<Pair<Int, Int>?>(null)
        private set
    var text by mutableStateOf(form?.ownText.orEmpty())
    var search by mutableStateOf<CoverSearchState>(CoverSearchState.Searching)
        private set
    var picked by mutableStateOf<CoverCandidate?>(null)
        private set
    /** The chosen picture as it loads; it can only be used once it has been seen. */
    var pickedImage by mutableStateOf<RemoteImage>(RemoteImage.Loading)
    var saving by mutableStateOf(false)
        private set
    var failure by mutableStateOf<CoverFailure?>(null)
        private set
    private var job: Job? = null

    init {
        viewModelScope.launch {
            if (book == null) load()
            if (book == null) {
                gone = true
                return@launch
            }
            search()
            coverId?.let { id ->
                size = withContext(Dispatchers.IO) {
                    val full = c.coverChanges.full(id)
                    // A thumbnail narrower than its 400 px has the size of the original; at 400 there is no telling.
                    if (full != null) imageSize(full) else imageSize(covers.file(id))?.takeIf { it.first != THUMB_WIDTH }
                }
            }
        }
    }

    private suspend fun load() {
        val edition = editionId?.let { c.db.catalog().editionById(it) } ?: return
        val work = c.db.catalog().workById(edition.workId) ?: return
        coverId = edition.coverAssetId
        book = CoverBook(work.title, work.authors, edition.isbn13, edition.language).also { text = it.ownText }
    }

    fun search() {
        val b = book ?: return
        if (text.isBlank()) text = b.ownText
        job?.cancel()
        search = CoverSearchState.Searching
        job = viewModelScope.launch {
            search = try {
                val r = c.coverChanges.search(coverQuery(b, text))
                CoverSearchState.Found(r.candidates, failedProviders(r.errors))
            } catch (e: ApiException) {
                CoverSearchState.Failed(CoverFailure(e.message))
            } catch (_: IOException) {
                CoverSearchState.Failed(CoverFailure(null))
            } catch (_: SerializationException) {
                // Something else answers at that address: as good as unreachable.
                CoverSearchState.Failed(CoverFailure(null))
            }
        }
    }

    fun pick(cover: CoverCandidate) {
        // The same one again is already loaded (or loading): starting over would wait for it forever.
        if (saving || picked?.url == cover.url) return
        picked = cover
        pickedImage = RemoteImage.Loading
        failure = null
    }

    /** A picture that does not exist or is a blank placeholder leaves the list. */
    fun drop(cover: CoverCandidate) {
        val found = search as? CoverSearchState.Found ?: return
        search = found.copy(covers = found.covers.filter { it.url != cover.url })
    }

    /** [onForm] gets the cover for the form; [onChanged], what changed in the library (null: nothing to change). */
    fun use(onForm: (coverId: String, source: String) -> Unit, onChanged: (CoverChange?) -> Unit) {
        val cover = picked ?: return
        if (saving) return
        saving = true
        failure = null
        viewModelScope.launch {
            try {
                val id = c.coverChanges.download(cover.url)
                if (editionId == null) onForm(id, cover.source) else onChanged(c.coverChanges.change(editionId, id))
                return@launch
            } catch (e: ApiException) {
                failure = CoverFailure(e.message)
            } catch (_: IOException) {
                failure = CoverFailure(null)
            } catch (_: SerializationException) {
                failure = CoverFailure(null)
            }
            saving = false
        }
    }

    /** In the app scope: "Undo" comes when this screen is already gone. */
    fun undo(change: CoverChange) = c.appScope.launch { c.coverChanges.undo(change) }

    private companion object {
        const val THUMB_WIDTH = 400
    }
}

/**
 * The current cover and the chosen one side by side, always in view, and the covers to choose from: those of
 * the same ISBN first. Nothing changes until "Use this cover". On a wide window the comparison goes at the side.
 */
@Composable
fun ChangeCoverScreen(vm: ChangeCoverViewModel, onUse: () -> Unit, onBack: () -> Unit) {
    val width = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.width.toDp() }
    val wide = navLayoutFor(width.value) == NavLayout.Rail
    val book = vm.book
    BackScaffold(
        stringResource(R.string.covers_change),
        onBack = onBack,
        close = true,
        bottomBar = {
            if (!wide && book != null) {
                Surface(color = MaterialTheme.colorScheme.surface) {
                    Column(Modifier.fillMaxWidth().navigationBarsPadding()) {
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        UseButton(vm, onUse, Modifier.padding(horizontal = Spacing.page, vertical = 12.dp))
                    }
                }
            }
        },
    ) { inner ->
        val page = Modifier.fillMaxSize().padding(inner).consumeWindowInsets(inner)
        when {
            vm.gone -> EmptyState(Icons.Default.SearchOff, stringResource(R.string.detail_missing), page, action = stringResource(R.string.detail_back) to onBack)
            book == null -> LoadingState(page)
            wide -> Row(page) {
                Column(
                    Modifier.width(300.dp).fillMaxHeight().verticalScroll(rememberScrollState()).padding(Spacing.page),
                    verticalArrangement = Arrangement.spacedBy(Spacing.page),
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(Spacing.page)) { Sides(vm, 112.dp) }
                    About(vm)
                    UseButton(vm, onUse)
                }
                VerticalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Results(vm, Modifier.weight(1f).imePadding())
            }
            else -> Column(page) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = Spacing.page).padding(bottom = 12.dp),
                    horizontalArrangement = Arrangement.spacedBy(Spacing.page),
                ) {
                    Sides(vm, 84.dp)
                    About(vm, Modifier.weight(1f))
                }
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Results(vm, Modifier.weight(1f).imePadding())
            }
        }
    }
}

@Composable
private fun UseButton(vm: ChangeCoverViewModel, onUse: () -> Unit, modifier: Modifier = Modifier) {
    Button(
        onClick = onUse,
        enabled = !vm.saving && vm.pickedImage is RemoteImage.Loaded,
        modifier = modifier.fillMaxWidth().heightIn(min = 56.dp).testTag("useCover"),
    ) { BusyLabel(vm.saving, stringResource(if (vm.saving) R.string.common_saving else R.string.covers_use)) }
}

/** The two covers compared, each with its real size in pixels. */
@Composable
private fun Sides(vm: ChangeCoverViewModel, width: Dp) {
    val book = vm.book ?: return
    Side(stringResource(R.string.covers_current), vm.size, width) {
        Cover(vm.covers, vm.coverId, book.title, width, authors = book.authors)
    }
    val picked = vm.picked
    val loaded = vm.pickedImage as? RemoteImage.Loaded
    Side(stringResource(R.string.covers_new), loaded?.let { it.width to it.height }, width) {
        if (picked == null) {
            Box(Modifier.width(width).heightIn(min = width * 1.5f).border(1.dp, MaterialTheme.colorScheme.outline, MaterialTheme.shapes.small))
        } else {
            // A new picture is a new image: its state starts over.
            key(picked.url) {
                RemoteCover(picked.url, Modifier.width(width), under = picked.previewUrl, original = true) { image ->
                    vm.pickedImage = if (image is RemoteImage.Loaded && image.blank) RemoteImage.Failed(missing = true) else image
                }
            }
        }
    }
}

private val RemoteImage.Loaded.blank get() = minOf(width, height) < MIN_COVER_SIDE

@Composable
private fun Side(label: String, size: Pair<Int, Int>?, width: Dp, cover: @Composable () -> Unit) {
    Column(Modifier.width(width).semantics(mergeDescendants = true) {}, horizontalAlignment = Alignment.CenterHorizontally) {
        cover()
        Text(label, Modifier.padding(top = 8.dp), style = MaterialTheme.typography.labelLarge)
        Text(
            size?.let { (w, h) -> str(R.string.covers_size, "w" to w, "h" to h) }.orEmpty(),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
        )
    }
}

/** What the chosen cover is, or what to do; and what went wrong. Read aloud as it changes. */
@Composable
private fun About(vm: ChangeCoverViewModel, modifier: Modifier = Modifier) {
    val picked = vm.picked
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(modifier.semantics { liveRegion = LiveRegionMode.Polite }, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (picked == null) {
            Text(stringResource(R.string.covers_pick), style = MaterialTheme.typography.bodyMedium, color = muted)
            return@Column
        }
        Text(picked.title, style = BookTitle.compact, maxLines = 2, overflow = TextOverflow.Ellipsis)
        Text(describe(picked), style = MaterialTheme.typography.bodySmall, color = muted, maxLines = 3, overflow = TextOverflow.Ellipsis)
        val image = vm.pickedImage
        val failure = vm.failure
        when {
            failure != null -> Text(failureText(failure), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            image is RemoteImage.Failed -> Text(stringResource(R.string.covers_loadFailed), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            image is RemoteImage.Loaded && image.width < SMALL_COVER_WIDTH ->
                Text(stringResource(R.string.covers_smallHint), style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun failureText(f: CoverFailure) = f.message ?: stringResource(R.string.errors_network)

/** "Planeta, 2006 · Google Books", with "Ebook" when it is one. */
@Composable
private fun describe(c: CoverCandidate): String =
    listOfNotNull(
        listOfNotNull(c.publisher, c.publishedYear?.toString()).joinToString(", ").ifEmpty { null },
        stringResource(R.string.covers_ebook).takeIf { c.ebook },
        c.source,
    ).joinToString(" · ")

@Composable
private fun Results(vm: ChangeCoverViewModel, modifier: Modifier = Modifier) {
    val state = vm.search
    val (same, others) = splitCovers((state as? CoverSearchState.Found)?.covers.orEmpty(), vm.book?.isbn13)
    val whole: (LazyGridScope.(key: String, content: @Composable () -> Unit) -> Unit) = { key, content ->
        item(key = key, span = { GridItemSpan(maxLineSpan) }) { content() }
    }
    LazyVerticalGrid(
        GridCells.Adaptive(96.dp),
        modifier.fillMaxSize().testTag("covers"),
        contentPadding = PaddingValues(Spacing.page),
        horizontalArrangement = Arrangement.spacedBy(Spacing.item),
        verticalArrangement = Arrangement.spacedBy(Spacing.page),
    ) {
        whole("query") { SearchBox(vm) }
        when (state) {
            CoverSearchState.Searching -> whole("searching") { Searching() }
            is CoverSearchState.Failed -> whole("failed") { Notice(failureText(state.why), retry = vm::search) }
            is CoverSearchState.Found -> {
                if (same.isEmpty() && others.isEmpty()) {
                    whole("empty") { Notice(stringResource(R.string.covers_emptyText), title = stringResource(R.string.covers_emptyTitle)) }
                }
                if (same.isNotEmpty()) {
                    whole("same") { GroupTitle(stringResource(R.string.covers_sameEdition)) }
                    items(same, key = { it.url }) { Choice(vm, it) }
                }
                if (others.isNotEmpty()) {
                    whole("others") { GroupTitle(stringResource(if (same.isEmpty()) R.string.covers_found else R.string.covers_otherEditions)) }
                    items(others, key = { it.url }) { Choice(vm, it) }
                }
                if (state.failed.isNotEmpty()) {
                    whole("providers") { Notice(str(R.string.covers_providersFailed, "names" to state.failed.joinToString(", ")), retry = vm::search) }
                }
            }
        }
    }
}

@Composable
private fun SearchBox(vm: ChangeCoverViewModel) {
    val focus = LocalFocusManager.current
    val go = {
        focus.clearFocus()
        vm.search()
    }
    OutlinedTextField(
        value = vm.text,
        onValueChange = { vm.text = it.take(MAX_COVER_QUERY) },
        label = { Text(stringResource(R.string.covers_searchLabel)) },
        singleLine = true,
        shape = MaterialTheme.shapes.large,
        trailingIcon = {
            IconButton(onClick = go) { Icon(Icons.Default.Search, contentDescription = stringResource(R.string.covers_search)) }
        },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { go() }),
        modifier = Modifier.fillMaxWidth().testTag("coverQuery"),
    )
}

@Composable
private fun GroupTitle(text: String) {
    Text(text, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleSmall)
}

@Composable
private fun Searching() {
    Row(
        Modifier.fillMaxWidth().padding(vertical = 24.dp).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
        horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 3.dp)
        Text(stringResource(R.string.covers_searching), color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun Notice(text: String, title: String? = null, retry: (() -> Unit)? = null) {
    Column(
        Modifier.fillMaxWidth().padding(vertical = 8.dp).semantics { liveRegion = LiveRegionMode.Polite },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        title?.let { Text(it, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center) }
        Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
        retry?.let { TextButton(onClick = it) { Text(stringResource(R.string.common_retry)) } }
    }
}

/** One cover to choose, with where it comes from. TalkBack reads it as a single option. */
@Composable
private fun Choice(vm: ChangeCoverViewModel, cover: CoverCandidate) {
    val selected = vm.picked?.url == cover.url
    val about = describe(cover)
    val accent = MaterialTheme.colorScheme.primary
    val shape = MaterialTheme.shapes.medium
    Column(
        Modifier
            .clip(shape)
            .selectable(selected, role = Role.RadioButton) { vm.pick(cover) }
            .border(2.dp, if (selected) accent else Color.Transparent, shape)
            .padding(6.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Box {
            RemoteCover(cover.previewUrl, Modifier.fillMaxWidth()) { image ->
                val broken = (image is RemoteImage.Loaded && image.blank) || (image is RemoteImage.Failed && image.missing)
                if (broken) vm.drop(cover)
            }
            if (selected) {
                Surface(Modifier.align(Alignment.TopEnd).padding(4.dp), shape = MaterialTheme.shapes.extraLarge, color = MaterialTheme.colorScheme.surface) {
                    Icon(Icons.Default.CheckCircle, contentDescription = null, tint = accent)
                }
            }
        }
        Text(
            about,
            Modifier.clearAndSetSemantics { contentDescription = "${cover.title}. $about" },
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 3,
            overflow = TextOverflow.Ellipsis,
        )
    }
}
