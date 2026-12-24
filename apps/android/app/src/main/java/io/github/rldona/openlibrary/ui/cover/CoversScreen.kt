package io.github.rldona.openlibrary.ui.cover

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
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
import io.github.rldona.openlibrary.core.CoverFilter
import io.github.rldona.openlibrary.core.filterByCover
import io.github.rldona.openlibrary.core.ftsQuery
import io.github.rldona.openlibrary.data.LibraryRow
import io.github.rldona.openlibrary.ui.components.BackScaffold
import io.github.rldona.openlibrary.ui.components.BookTitle
import io.github.rldona.openlibrary.ui.components.EmptyState
import io.github.rldona.openlibrary.ui.components.FillCover
import io.github.rldona.openlibrary.ui.components.LoadingState
import io.github.rldona.openlibrary.ui.components.Spacing
import io.github.rldona.openlibrary.ui.components.animateGridItem
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.stateIn

/** [counts]: how many books each filter has. */
data class CoversState(val filter: CoverFilter, val books: List<LibraryRow>, val counts: Map<CoverFilter, Int>)

class CoversViewModel(c: AppContainer) : ViewModel() {
    val covers = c.covers
    val filter = MutableStateFlow(CoverFilter.None)

    /** Null until the database answers. The sync's status is there because it downloads covers, and so their sizes. */
    val state: StateFlow<CoversState?> =
        combine(c.db.catalog().library(ftsQuery(""), true, emptyList()), filter, c.sync.status) { rows, chosen, _ ->
            val lists = CoverFilter.entries.associateWith { filterByCover(rows, it, covers::width) }
            CoversState(chosen, lists.getValue(chosen), lists.mapValues { it.value.size })
        }.flowOn(Dispatchers.IO).stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)
}

/** Books by the state of their cover (none, small, all), to look for another one book after book. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun CoversScreen(vm: CoversViewModel, onChoose: (editionId: String) -> Unit, onBack: () -> Unit) {
    val state by vm.state.collectAsStateWithLifecycle()
    BackScaffold(stringResource(R.string.nav_covers), onBack = onBack) { inner ->
        val s = state
        if (s == null) {
            LoadingState(Modifier.padding(inner))
            return@BackScaffold
        }
        Column(Modifier.fillMaxSize().padding(inner)) {
            Text(
                stringResource(R.string.covers_subtitle),
                Modifier.padding(horizontal = Spacing.page),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            FlowRow(Modifier.padding(horizontal = Spacing.page, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                CoverFilter.entries.forEach { f ->
                    val label = stringResource(filterLabel(f))
                    FilterChip(
                        selected = s.filter == f,
                        onClick = { vm.filter.value = f },
                        label = { Text(if (f == CoverFilter.All) label else "$label ${s.counts[f] ?: 0}") },
                        leadingIcon = if (s.filter == f) ({ Icon(Icons.Default.Check, contentDescription = null) }) else null,
                        modifier = Modifier.testTag("covers-$f"),
                    )
                }
            }
            if (s.books.isEmpty()) {
                EmptyState(
                    Icons.Outlined.Image,
                    stringResource(emptyLabel(s.filter)),
                    action = if (s.filter == CoverFilter.All) null else stringResource(R.string.covers_showAll) to { vm.filter.value = CoverFilter.All },
                )
            } else {
                // Another filter is another list: it starts from the top.
                key(s.filter) { Books(vm, s.books, onChoose) }
            }
        }
    }
}

@Composable
private fun Books(vm: CoversViewModel, books: List<LibraryRow>, onChoose: (String) -> Unit) {
    LazyVerticalGrid(
        GridCells.Adaptive(104.dp),
        Modifier.fillMaxSize().testTag("coverBooks"),
        state = rememberLazyGridState(),
        contentPadding = PaddingValues(Spacing.page),
        horizontalArrangement = Arrangement.spacedBy(Spacing.item),
        verticalArrangement = Arrangement.spacedBy(Spacing.page),
    ) {
        items(books, key = { it.editionId }) { b ->
            Column(
                animateGridItem().clip(MaterialTheme.shapes.small)
                    .clickable(onClickLabel = stringResource(R.string.covers_change)) { onChoose(b.editionId) }.padding(2.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                FillCover(vm.covers, b.coverAssetId, b.title, b.authors, b.metadataStatus == "provisional")
                Text(b.title, style = BookTitle.grid, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(
                    b.authors.joinToString(", ").ifEmpty { stringResource(R.string.book_unknownAuthor) },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

private fun filterLabel(f: CoverFilter) =
    when (f) {
        CoverFilter.None -> R.string.covers_show_none
        CoverFilter.Small -> R.string.covers_show_small
        CoverFilter.All -> R.string.covers_show_all
    }

private fun emptyLabel(f: CoverFilter) =
    when (f) {
        CoverFilter.None -> R.string.covers_none_none
        CoverFilter.Small -> R.string.covers_none_small
        CoverFilter.All -> R.string.covers_none_all
    }
