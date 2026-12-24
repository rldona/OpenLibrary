import { useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { COVER_FILTERS, type CoverFilter, type LibraryItem } from '@openlibrary/contracts/client';
import { api } from '../api';
import { ChangeCoverDialog } from '../components/coverSearch';
import { EmptyState, ErrorState, GridSkeleton } from '../components/states';
import { Cover, Icon } from '../components/ui';
import { keys } from '../lib/queries';
import { setParams, useLocation } from '../lib/router';
import { useI18n } from '../i18n';

const PAGE = 60;
const FILTERS = [...COVER_FILTERS, 'all'] as const;

/** The filter from the URL (`show`): books without a cover unless it says otherwise. */
const filterOf = (params: URLSearchParams): (typeof FILTERS)[number] =>
  FILTERS.find((f) => f === params.get('show')) ?? 'none';

/** Books by the state of their cover, to look for another one book after book. */
export function Covers() {
  const { t } = useI18n();
  const { params } = useLocation();
  const filter = filterOf(params);
  const q = params.get('q') ?? undefined;
  const cover = filter === 'all' ? undefined : filter;
  const [changing, setChanging] = useState<LibraryItem | null>(null);

  const lib = useInfiniteQuery({
    queryKey: [...keys.library, 'covers', { q, cover }],
    queryFn: ({ pageParam }) => api.library({ q, cover, limit: PAGE, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.items.length, 0);
      return loaded < last.total ? loaded : undefined;
    },
  });
  const items = lib.data?.pages.flatMap((p) => p.items) ?? [];
  const total = lib.data?.pages[0]?.total ?? 0;
  const show = (f: string) => setParams({ show: f === 'none' ? undefined : f }, { replace: true });

  return (
    <>
      <div className="vh">
        <div>
          <h1 tabIndex={-1}>{t('nav.covers')}</h1>
          <p className="sub">{t('covers.subtitle')}</p>
        </div>
      </div>

      <div className="filters" role="group" aria-label={t('library.filters')}>
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            className={`chip-btn ${filter === f ? 'on' : ''}`}
            aria-pressed={filter === f}
            onClick={() => show(f)}
          >
            {filter === f && <Icon name="check" size={16} />}
            {t(`covers.show.${f}`)} {f !== 'all' && <Count cover={f} q={q} />}
          </button>
        ))}
        {q && (
          <button
            type="button"
            className="input-chip"
            aria-label={t('library.removeFilter', { filter: `“${q}”` })}
            onClick={() => setParams({ q: undefined }, { replace: true })}
          >
            “{q}”
            <Icon name="x" size={14} />
          </button>
        )}
      </div>

      {lib.isPending && <GridSkeleton />}
      {lib.isError && !items.length && (
        <ErrorState message={t('library.loadError')} error={lib.error} onRetry={() => void lib.refetch()} />
      )}
      {lib.isSuccess && !items.length && (
        <EmptyState
          icon={q ? 'search' : 'image'}
          title={t(q ? 'library.noMatchesTitle' : `covers.none.${filter}`)}
          action={
            filter !== 'all' && (
              <button className="btn" onClick={() => show('all')}>
                {t('covers.showAll')}
              </button>
            )
          }
        />
      )}
      <div className="grid">
        {items.map((it) => (
          <button key={it.editionId} type="button" className="card" onClick={() => setChanging(it)}>
            <Cover
              assetId={it.coverAssetId}
              title={it.title}
              authors={it.authors}
              seed={it.editionId}
              decorative
            />
            <span>
              <span className="t">{it.title}</span>
              <span className="a">{it.authors.join(', ') || ' '}</span>
            </span>
          </button>
        ))}
      </div>
      {lib.hasNextPage && (
        <div className="more">
          <button className="btn" disabled={lib.isFetchingNextPage} onClick={() => void lib.fetchNextPage()}>
            {lib.isFetchingNextPage
              ? t('common.loading')
              : t('library.loadMore', { n: total - items.length })}
          </button>
        </div>
      )}
      {changing && <ChangeCoverDialog book={changing} onClose={() => setChanging(null)} />}
    </>
  );
}

/** How many books a filter has, next to its name. */
function Count({ cover, q }: { cover: CoverFilter; q: string | undefined }) {
  const count = useQuery({
    queryKey: [...keys.library, 'covers-count', { q, cover }],
    queryFn: () => api.library({ q, cover, limit: 1 }),
  });
  return count.data ? <span className="muted">{count.data.total}</span> : null;
}
