package io.github.rldona.openlibrary.ui.ebooks

import androidx.annotation.StringRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.AnimatedVisibilityScope
import androidx.compose.animation.ExperimentalSharedTransitionApi
import androidx.compose.animation.SharedTransitionScope
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.SearchOff
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material3.AppBarWithSearch
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExpandedFullScreenSearchBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SearchBarDefaults
import androidx.compose.material3.SearchBarValue
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberSearchBarState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import io.github.rldona.openlibrary.AppContainer
import io.github.rldona.openlibrary.R
import io.github.rldona.openlibrary.core.PaperIndex
import io.github.rldona.openlibrary.core.ebookAuthors
import io.github.rldona.openlibrary.core.ebookKinds
import io.github.rldona.openlibrary.core.plural
import io.github.rldona.openlibrary.core.shapeEbooks
import io.github.rldona.openlibrary.data.EbookEntity
import io.github.rldona.openlibrary.data.LibrarySort
import io.github.rldona.openlibrary.sync.CoverStore
import io.github.rldona.openlibrary.sync.SyncStatus
import io.github.rldona.openlibrary.ui.components.BookTitle
import io.github.rldona.openlibrary.ui.components.Cover
import io.github.rldona.openlibrary.ui.components.EmptyState
import io.github.rldona.openlibrary.ui.components.FillCover
import io.github.rldona.openlibrary.ui.components.LoadingState
import io.github.rldona.openlibrary.ui.components.LocalSnackbar
import io.github.rldona.openlibrary.ui.components.Spacing
import io.github.rldona.openlibrary.ui.components.SyncBar
import io.github.rldona.openlibrary.ui.components.pageListItemColors
import io.github.rldona.openlibrary.ui.library.DropdownLabel
import io.github.rldona.openlibrary.ui.library.FavoriteBadge
import io.github.rldona.openlibrary.ui.library.FavoriteButton
import io.github.rldona.openlibrary.ui.library.FavoritesChip
import io.github.rldona.openlibrary.ui.library.FitRow
import io.github.rldona.openlibrary.ui.library.SORT_LABELS
import io.github.rldona.openlibrary.ui.library.ViewSortMenu
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Several of a kind ("Audiobooks"), for the filter. */
@StringRes
fun ebookKindLabel(kind: String): Int =
    when (kind) {
        "pdf" -> R.string.ebooks_kind_pdf
        "audiobook" -> R.string.ebooks_kind_audiobook
        "comic" -> R.string.ebooks_kind_comic
        else -> R.string.ebooks_kind_ebook
    }

data class EbooksState(
    val items: List<EbookEntity> = emptyList(),
    val loaded: Boolean = false,
    /** Every ebook, the hidden ones too, before searching or filtering. */
    val total: Int = 0,
    /** How many are hidden, and whether they are what is shown. */
    val hiddenCount: Int = 0,
    val hidden: Boolean = false,
    val favorites: Boolean = false,
    val kind: String? = null,
    val author: String? = null,
    val sort: LibrarySort = LibrarySort.Title,
    val kinds: List<Pair<String, Int>> = emptyList(),
    val authors: List<Pair<String, Int>> = emptyList(),
    /** The ids of those that are also on paper. */
    val onPaper: Set<String> = emptySet(),
) {
    val filtered get() = kind != null || author != null || favorites || hidden
}

/** The electronic books, from the local copy: works with the server off. */
class EbooksViewModel(private val c: AppContainer) : ViewModel() {
    val query = MutableStateFlow("")
    /** Changes when the text of the search has to go. */
    val searchCleared = MutableStateFlow(0)
    val kind = MutableStateFlow<String?>(null)
    val author = MutableStateFlow<String?>(null)
    val favorites = MutableStateFlow(false)
    val hidden = MutableStateFlow(false)
    val covers = c.covers
    val status = c.sync.status
    val syncState = c.db.sync().stateFlow()
    val pending = c.db.outbox().pendingCount()
    val problems = c.db.outbox().problemCount()

    val state: StateFlow<EbooksState> =
        combine(
            c.db.ebooks().all(),
            query,
            combine(kind, author, ::Pair),
            combine(favorites, hidden, ::Pair),
            c.libraryPrefs.ebookSort,
        ) { all, q, (k, a), (fav, hid), sort ->
            val side = all.filter { it.hidden == hid }
            EbooksState(
                items = shapeEbooks(side, q, k, a, sort, fav),
                loaded = true,
                total = all.size,
                hiddenCount = all.count { it.hidden },
                hidden = hid,
                favorites = fav,
                kind = k,
                author = a,
                sort = sort,
                kinds = ebookKinds(side),
                authors = ebookAuthors(side),
            )
        }
            .combine(c.db.ebooks().paperBooks().map(::PaperIndex)) { st, paper ->
                st.copy(onPaper = st.items.filter { paper.worksOf(it).isNotEmpty() }.mapTo(HashSet()) { it.id })
            }
            .flowOn(Dispatchers.Default).stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), EbooksState())

    fun setSort(sort: LibrarySort) = viewModelScope.launch { c.libraryPrefs.setEbookSort(sort) }

    /** Only the ebooks by [name], or all of them: whatever was searched or filtered before goes. */
    fun showAuthor(name: String?) {
        showHidden(false)
        author.value = name
        searchCleared.value++
    }

    /** The hidden books are another list, with its own formats and authors: the filters start again. */
    fun showHidden(on: Boolean) {
        kind.value = null
        author.value = null
        favorites.value = false
        hidden.value = on
    }

    fun toggleFavorite(book: EbookEntity) = viewModelScope.launch {
        c.writes.editEbook(book, JsonObject(mapOf("favorite" to JsonPrimitive(!book.favorite))))
    }

    fun refresh() = viewModelScope.launch { c.sync.sync() }
}

/** "Paper | Digital", under the search bar on both sides of the library. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PaperDigitalSwitch(digital: Boolean, onChange: (Boolean) -> Unit) {
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp)) {
        listOf(false to R.string.ebooks_paper, true to R.string.ebooks_digital).forEachIndexed { i, (value, label) ->
            SegmentedButton(
                selected = digital == value,
                onClick = { onChange(value) },
                shape = SegmentedButtonDefaults.itemShape(i, 2),
                modifier = Modifier.testTag(if (value) "digital" else "paper"),
            ) { Text(stringResource(label)) }
        }
    }
}

/** The digital side of the library: the ebooks of the Drive folder, with the library's own search, order and views. */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalSharedTransitionApi::class)
@Composable
fun EbooksScreen(
    vm: EbooksViewModel,
    now: Long,
    sharedTransitionScope: SharedTransitionScope,
    animatedVisibilityScope: AnimatedVisibilityScope,
    switch: @Composable () -> Unit,
    onOpen: (String) -> Unit,
    onReview: () -> Unit,
) {
    val state by vm.state.collectAsStateWithLifecycle()
    val status by vm.status.collectAsStateWithLifecycle()
    val sync by vm.syncState.collectAsStateWithLifecycle(null)
    val pending by vm.pending.collectAsStateWithLifecycle(0)
    val problems by vm.problems.collectAsStateWithLifecycle(0)
    val snackbar = LocalSnackbar.current
    var grid by rememberSaveable { mutableStateOf(true) }

    val searchState = rememberSearchBarState()
    val text = rememberTextFieldState(vm.query.value)
    LaunchedEffect(text) { snapshotFlow { text.text.toString() }.collect { vm.query.value = it } }
    val cleared by vm.searchCleared.collectAsStateWithLifecycle()
    LaunchedEffect(cleared) { if (cleared > 0) text.clearText() }
    val scope = rememberCoroutineScope()
    val expanded = searchState.currentValue == SearchBarValue.Expanded
    val collapse: () -> Unit = { scope.launch { searchState.animateToCollapsed() } }
    val searchScroll = SearchBarDefaults.enterAlwaysSearchBarScrollBehavior()

    val inputField = @Composable {
        SearchBarDefaults.InputField(
            textFieldState = text,
            searchBarState = searchState,
            onSearch = { collapse() },
            placeholder = { Text(stringResource(R.string.search_ebooks), maxLines = 1, overflow = TextOverflow.Ellipsis) },
            leadingIcon = {
                if (expanded) {
                    IconButton(onClick = collapse) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.detail_back))
                    }
                } else {
                    Icon(Icons.Default.Search, contentDescription = null)
                }
            },
            trailingIcon = {
                if (text.text.isNotEmpty()) {
                    IconButton(onClick = { text.clearText() }) {
                        Icon(Icons.Default.Close, contentDescription = stringResource(R.string.common_close))
                    }
                }
            },
            modifier = Modifier.testTag("searchEbooks"),
        )
    }

    Scaffold(
        Modifier.nestedScroll(searchScroll.nestedScrollConnection),
        topBar = {
            val scrolled = searchScroll.scrollState.contentOffset < 0f
            val header by animateColorAsState(
                if (scrolled) MaterialTheme.colorScheme.surfaceContainer else MaterialTheme.colorScheme.background,
                label = "header",
            )
            Column(Modifier.background(header).statusBarsPadding()) {
                // Always there, even with no ebooks: the switch below stays in the same place on both sides.
                AppBarWithSearch(
                    state = searchState,
                    inputField = inputField,
                    actions = { ViewSortMenu(grid, { grid = it }, state.sort, vm::setSort) },
                    colors = SearchBarDefaults.appBarWithSearchColors(
                        appBarContainerColor = Color.Transparent,
                        scrolledAppBarContainerColor = Color.Transparent,
                    ),
                    windowInsets = WindowInsets(0),
                    scrollBehavior = searchScroll,
                )
                AnimatedVisibility(!scrolled) { switch() }
                if (state.total > 0) Filters(state, vm)
                SyncBar(status, sync?.lastSyncAt, now, pending = pending, problems = problems, onReview = onReview, onlyProblems = true)
            }
        },
        snackbarHost = { snackbar.ScreenHost() },
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets(0),
    ) { inner ->
        PullToRefreshBox(
            isRefreshing = status is SyncStatus.Running,
            onRefresh = { vm.refresh() },
            modifier = Modifier.fillMaxSize().padding(inner),
        ) {
            when {
                !state.loaded -> LoadingState()
                state.total == 0 ->
                    EmptyState(Icons.Outlined.CloudOff, stringResource(R.string.ebooks_noneTitle), text = stringResource(R.string.ebooks_noneText))
                state.items.isEmpty() && state.favorites && state.kind == null && state.author == null && text.text.isEmpty() ->
                    EmptyState(
                        Icons.Default.FavoriteBorder,
                        stringResource(R.string.favorites_emptyTitle),
                        text = stringResource(R.string.favorites_emptyText),
                    )
                state.items.isEmpty() ->
                    EmptyState(
                        Icons.Default.SearchOff,
                        stringResource(R.string.library_noMatchesTitle),
                        text = stringResource(R.string.library_noMatchesText),
                    )
                else -> Books(state, vm.covers, grid, sharedTransitionScope, animatedVisibilityScope, vm::toggleFavorite, onOpen)
            }
        }
    }

    ExpandedFullScreenSearchBar(state = searchState, inputField = inputField) {
        if (state.filtered) {
            Filters(state, vm)
        }
        when {
            text.text.isEmpty() -> Unit
            state.items.isEmpty() ->
                Text(stringResource(R.string.library_noMatchesText), Modifier.padding(16.dp), style = MaterialTheme.typography.bodyMedium)
            else ->
                LazyColumn(Modifier.fillMaxSize()) {
                    items(state.items, key = { it.id }) { b ->
                        BookRow(b, b.id in state.onPaper, vm.covers, onFavorite = { vm.toggleFavorite(b) }) {
                            // Closed at once: the book slides in over the list, not over the search.
                            scope.launch { searchState.snapTo(0f) }
                            onOpen(b.id)
                        }
                    }
                }
        }
    }
}

/** Favorites, format, author and, when there are any, the hidden books, in one row that always fits. */
@Composable
private fun Filters(state: EbooksState, vm: EbooksViewModel) {
    Box(Modifier.padding(horizontal = 12.dp, vertical = 4.dp)) {
        FitRow(gap = 8.dp) {
            FavoritesChip(state.favorites) { vm.favorites.value = !state.favorites }
            FilterMenu(
                state.kind?.let { stringResource(ebookKindLabel(it)) } ?: stringResource(R.string.book_format),
                stringResource(R.string.ebooks_anyFormat),
                state.kinds.map { (k, n) -> Triple(k, stringResource(ebookKindLabel(k)), n) },
                state.kind,
                "ebookKind",
                { vm.kind.value = it },
            )
            FilterMenu(
                state.author ?: stringResource(R.string.ebooks_author),
                stringResource(R.string.ebooks_allAuthors),
                state.authors.map { (a, n) -> Triple(a, a, n) },
                state.author,
                "ebookAuthor",
                { vm.author.value = it },
            )
            if (state.hiddenCount > 0 || state.hidden) {
                FilterChip(
                    modifier = Modifier.testTag("ebooksHidden"),
                    selected = state.hidden,
                    onClick = { vm.showHidden(!state.hidden) },
                    label = {
                        Text(stringResource(R.string.ebooks_hidden) + " " + state.hiddenCount, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    },
                )
            }
        }
    }
}

@Composable
private fun FilterMenu(
    label: String,
    all: String,
    options: List<Triple<String, String, Int>>,
    selected: String?,
    tag: String,
    onSelect: (String?) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    Box {
        FilterChip(
            modifier = Modifier.fillMaxWidth().testTag(tag),
            selected = selected != null,
            onClick = { open = true },
            label = { DropdownLabel(label) },
        )
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            DropdownMenuItem(
                text = { Text(all) },
                onClick = { onSelect(null); open = false },
                leadingIcon = { if (selected == null) Icon(Icons.Default.Check, contentDescription = null) },
            )
            options.forEach { (value, name, n) ->
                DropdownMenuItem(
                    text = { Text(name) },
                    trailingIcon = { Text(n.toString(), color = MaterialTheme.colorScheme.onSurfaceVariant) },
                    onClick = { onSelect(value); open = false },
                    leadingIcon = { if (value == selected) Icon(Icons.Default.Check, contentDescription = null) },
                )
            }
        }
    }
}

/** "EPUB · M4B". */
internal fun formatNames(b: EbookEntity) = b.formats.map { it.format.uppercase() }.distinct()

/** "EPUB · M4B", and "Paper" if the book is also on a shelf. */
@Composable
private fun formats(b: EbookEntity, onPaper: Boolean) =
    (formatNames(b) + listOfNotNull(stringResource(R.string.ebooks_paper).takeIf { onPaper })).joinToString(" · ")

@OptIn(ExperimentalSharedTransitionApi::class)
@Composable
private fun Books(
    state: EbooksState,
    covers: CoverStore,
    grid: Boolean,
    sharedTransitionScope: SharedTransitionScope,
    animatedVisibilityScope: AnimatedVisibilityScope,
    onFavorite: (EbookEntity) -> Unit,
    onOpen: (String) -> Unit,
) {
    val header = @Composable { modifier: Modifier ->
        Row(modifier.padding(vertical = 4.dp)) {
            Text(
                plural(R.string.library_books_one, R.string.library_books_other, state.items.size),
                Modifier.weight(1f),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                stringResource(SORT_LABELS.first { it.first == state.sort }.second),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
    val shared = @Composable { id: String ->
        with(sharedTransitionScope) {
            Modifier.sharedElement(rememberSharedContentState("ebook-$id"), animatedVisibilityScope = animatedVisibilityScope)
        }
    }
    if (!grid) {
        LazyColumn(Modifier.fillMaxSize().testTag("ebooks"), contentPadding = PaddingValues(bottom = 24.dp)) {
            item { header(Modifier.padding(horizontal = 16.dp)) }
            items(state.items, key = { it.id }) { b ->
                Column {
                    BookRow(b, b.id in state.onPaper, covers, shared(b.id), onFavorite = { onFavorite(b) }) { onOpen(b.id) }
                    HorizontalDivider(Modifier.padding(start = 82.dp), color = MaterialTheme.colorScheme.outlineVariant)
                }
            }
        }
        return
    }
    LazyVerticalGrid(
        GridCells.Adaptive(104.dp),
        Modifier.fillMaxSize().testTag("ebooks"),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 24.dp),
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        item(span = { GridItemSpan(maxLineSpan) }) { header(Modifier) }
        items(state.items, key = { it.id }) { b ->
            Column(
                Modifier.clip(MaterialTheme.shapes.small).clickable { onOpen(b.id) }.padding(2.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Box {
                    FillCover(covers, b.coverAssetId, b.title, b.authors, provisional = false, modifier = shared(b.id))
                    // Only favorites wear the heart, as in the library; the details toggle it.
                    if (b.favorite) FavoriteBadge(Modifier.align(Alignment.BottomEnd).padding(6.dp))
                }
                Text(b.title, style = BookTitle.grid, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(
                    b.authors.joinToString(", ").ifEmpty { stringResource(R.string.book_unknownAuthor) },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(formats(b, b.id in state.onPaper), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

@Composable
private fun BookRow(b: EbookEntity, onPaper: Boolean, covers: CoverStore, coverModifier: Modifier = Modifier, onFavorite: () -> Unit, onClick: () -> Unit) {
    ListItem(
        onClick = onClick,
        verticalAlignment = Alignment.Top,
        leadingContent = { Cover(covers, b.coverAssetId, b.title, Spacing.rowCover, modifier = coverModifier, authors = b.authors) },
        trailingContent = { FavoriteButton(b.favorite, onClick = onFavorite) },
        supportingContent = {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    b.authors.joinToString(", ").ifEmpty { stringResource(R.string.book_unknownAuthor) },
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                val imprint = listOfNotNull(b.publisher, b.publishedYear?.toString()).joinToString(" · ")
                if (imprint.isNotEmpty()) Text(imprint, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(formats(b, onPaper), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
            }
        },
        colors = pageListItemColors(),
    ) { Text(b.title, style = BookTitle.list, maxLines = 2, overflow = TextOverflow.Ellipsis) }
}
