import { useEffect, useId, useRef, useState } from 'react';
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  EBOOK_KINDS,
  EBOOK_SORTS,
  formatIsbn,
  type EbookDTO,
  type EbookQuery,
  type EbookSource,
} from '@openlibrary/contracts/client';
import { api, coverUrl, errorText } from '../api';
import { CoverButton } from '../components/coverViewer';
import { SidePanel } from '../components/dialog';
import { SelectMenu } from '../components/menu';
import { Notes } from '../components/notes';
import { useToast } from '../components/snackbar';
import { BusyLabel, EmptyState, ErrorState, GridSkeleton, LoadingState } from '../components/states';
import { Banner, Cover, Icon } from '../components/ui';
import { fmtAgo, fmtBytes, fmtDate, langName } from '../lib/format';
import { useListView } from '../lib/listView';
import { useNavMode } from '../lib/media';
import { invalidateEbooks, keys } from '../lib/queries';
import { navigate, setParams, useLocation } from '../lib/router';
import { useDocumentTitle } from '../lib/title';
import { useI18n } from '../i18n';
import { EbookCoverDialog, EbookForm, useEbookCover, useEbookMarks } from './EbookEdit';
import { ConnectEbooks, EbookFolderDialog } from './EbookFolder';

const PAGE = 60;
const pick = <T extends string>(options: readonly T[], value: string | null) =>
  options.find((o) => o === value);
const set = (patch: Record<string, string | undefined>) => setParams(patch, { replace: true });
const NO_FILTERS = {
  q: undefined,
  kind: undefined,
  author: undefined,
  favorite: undefined,
  hidden: undefined,
};
const clear = () => set(NO_FILTERS);

/** On phones the bottom bar has no room for Ebooks: the Library is "Paper" and "Digital". */
export function PaperOrDigital({ digital }: { digital: boolean }) {
  const { t } = useI18n();
  if (useNavMode() !== 'bar') return null;
  const link = (to: string, label: string, on: boolean) => (
    <a
      href={to}
      className={on ? 'on' : ''}
      aria-current={on ? 'page' : undefined}
      onClick={(e) => {
        e.preventDefault();
        navigate(to);
      }}
    >
      {label}
    </a>
  );
  return (
    <nav className="seg paper-digital" aria-label={t('ebooks.paperOrDigital')}>
      {link('/', t('ebooks.paper'), !digital)}
      {link('/ebooks', t('ebooks.digital'), digital)}
    </nav>
  );
}

/** The electronic books of the owner's Google Drive folder. */
export function Ebooks() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  const [folderOpen, setFolderOpen] = useState(false);
  const source = useQuery({
    queryKey: keys.ebookSource,
    queryFn: api.ebookSource,
    refetchInterval: (q) => (q.state.data?.scanning ? 1500 : q.state.data?.unread ? 5000 : 60_000),
  });
  const s = source.data;

  async function act(fn: () => Promise<EbookSource>) {
    try {
      qc.setQueryData(keys.ebookSource, await fn());
    } catch (e) {
      toast(errorText(e, t), { kind: 'error' });
    }
  }

  // Opening the section brings it up to date.
  const refreshed = useRef(false);
  useEffect(() => {
    if (!s || refreshed.current) return;
    refreshed.current = true;
    if (s.available && s.stale && !s.scanning)
      void api
        .scanEbooks()
        .then((next) => qc.setQueryData(keys.ebookSource, next))
        .catch(() => undefined);
  }, [s, qc]);

  // A look that ended, or a change in what is shown, asks for the list again.
  const version = s && `${s.lastScanAt} ${s.total} ${s.unread} ${s.openReader?.changedAt}`;
  const shown = useRef(version);
  useEffect(() => {
    if (shown.current !== undefined && shown.current !== version) invalidateEbooks(qc);
    shown.current = version;
  }, [version, qc]);

  const summary = !s
    ? t('common.loading')
    : [
        t(s.total - s.hidden === 1 ? 'ebooks.count.one' : 'ebooks.count.other', { n: s.total - s.hidden }),
        s.scanning
          ? t('ebooks.scanning')
          : s.lastScanAt && t('ebooks.updated', { when: fmtAgo(s.lastScanAt) }),
        !s.scanning && s.unread > 0 && t('ebooks.unread', { n: s.unread }),
      ]
        .filter(Boolean)
        .join(' · ');
  const showList = !!s && (s.total > 0 || !!s.lastScanAt);

  return (
    <>
      <PaperOrDigital digital />
      <div className="vh">
        <div>
          <h1 tabIndex={-1}>{t('nav.ebooks')}</h1>
          {(!s || s.folder || s.total > 0) && (
            <p className="sub" role="status">
              {summary}
            </p>
          )}
        </div>
        {s && (s.folder || showList) && (
          <div className="actions tight">
            {s.folder && (
              <button className="btn" disabled={s.scanning} onClick={() => void act(api.scanEbooks)}>
                <BusyLabel busy={s.scanning} busyText={t('ebooks.refreshing')}>
                  <Icon name="rotate" size={16} /> {t('ebooks.refresh')}
                </BusyLabel>
              </button>
            )}
            <button className="btn" onClick={() => setFolderOpen(true)}>
              <Icon name="folder" size={16} /> {t('ebooks.folder')}
            </button>
          </div>
        )}
      </div>

      {source.isPending && <GridSkeleton />}
      {source.isError && !s && <ErrorState error={source.error} onRetry={() => void source.refetch()} />}

      {s?.lastError && !s.scanning && (
        <Banner kind="err">
          {s.lastError} {s.total > 0 && t('ebooks.listKept')}
        </Banner>
      )}
      {!!s?.pendingRemoval && (
        <Banner kind="warn">
          <p>{t('ebooks.removal.text', { n: s.pendingRemoval, total: s.total })}</p>
          <div className="actions tight">
            <button
              className="btn sm danger"
              disabled={s.scanning}
              onClick={() => void act(() => api.answerEbookRemoval('remove'))}
            >
              {t('ebooks.removal.remove')}
            </button>
            <button
              className="btn sm"
              disabled={s.scanning}
              onClick={() => void act(() => api.answerEbookRemoval('keep'))}
            >
              {t('ebooks.removal.keep')}
            </button>
          </div>
        </Banner>
      )}
      {s?.folder && s.settling && s.total > 0 && !s.lastError && (
        <Banner kind="info">{t('ebooks.settling')}</Banner>
      )}
      {s && !s.folder && s.total > 0 && <Banner kind="info">{t('ebooks.notConnected')}</Banner>}

      {s && !s.folder && !s.total && (s.available ? <ConnectEbooks source={s} /> : <NotAvailable />)}
      {s?.folder && !showList && !s.lastError && <GridSkeleton />}
      {showList && <EbookList empty={!s.total} />}

      <EbookPanel />
      {folderOpen && s && <EbookFolderDialog source={s} onClose={() => setFolderOpen(false)} />}
    </>
  );
}

function NotAvailable() {
  const { t } = useI18n();
  return <EmptyState icon="key" title={t('ebooks.notAvailable')} text={t('ebooks.notAvailableText')} />;
}

function EbookList({ empty }: { empty: boolean }) {
  const { t } = useI18n();
  const { params } = useLocation();
  const [view, setView] = useListView('ebooks');
  const q: EbookQuery = {
    q: params.get('q') ?? undefined,
    kind: pick(EBOOK_KINDS, params.get('kind')),
    author: params.get('author') ?? undefined,
    favorite: params.get('favorite') === 'true' || undefined,
    hidden: params.get('hidden') === 'true' || undefined,
    sort: pick(EBOOK_SORTS, params.get('sort')) ?? 'title',
  };
  const filtered = !!(q.q || q.kind || q.author || q.favorite || q.hidden);
  const mark = useEbookMarks();
  const list = useInfiniteQuery({
    queryKey: [...keys.ebooks, q],
    queryFn: ({ pageParam }) => api.ebooks({ ...q, limit: PAGE, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.items.length, 0);
      return last.items.length && loaded < last.total ? loaded : undefined;
    },
    placeholderData: keepPreviousData,
  });
  const facets = useQuery({
    queryKey: [...keys.ebooks, 'facets', !!q.hidden],
    queryFn: () => api.ebookFacets(!!q.hidden),
    placeholderData: keepPreviousData,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const total = list.data?.pages[0]?.total ?? 0;
  const stale = list.isPlaceholderData;

  if (empty) return <EmptyState icon="folder" title={t('ebooks.emptyTitle')} text={t('ebooks.emptyText')} />;

  return (
    <>
      <div className="filters" role="group" aria-label={t('library.filters')}>
        {facets.data && (facets.data.favorites > 0 || q.favorite) && (
          <button
            type="button"
            className={`chip-btn ${q.favorite ? 'on' : ''}`}
            aria-pressed={!!q.favorite}
            onClick={() => set({ favorite: q.favorite ? undefined : 'true' })}
          >
            <Icon name={q.favorite ? 'check' : 'heart'} size={16} />
            {t('nav.favorites')} <span className="muted">{facets.data.favorites}</span>
          </button>
        )}
        {facets.data &&
          facets.data.kinds.length > 1 &&
          facets.data.kinds.map(({ kind, count }) => (
            <button
              key={kind}
              type="button"
              className={`chip-btn ${q.kind === kind ? 'on' : ''}`}
              aria-pressed={q.kind === kind}
              onClick={() => set({ kind: q.kind === kind ? undefined : kind })}
            >
              {q.kind === kind && <Icon name="check" size={16} />}
              {t(`ebooks.kind.${kind}`)} <span className="muted">{count}</span>
            </button>
          ))}
        <SelectMenu
          name={t('ebooks.author')}
          items={[
            { value: '', label: t('ebooks.allAuthors') },
            ...(facets.data?.authors ?? []).map((a) => ({ value: a.name, label: `${a.name} (${a.count})` })),
          ]}
          value={q.author ?? ''}
          active={!!q.author}
          onChange={(v) => set({ author: v || undefined })}
        >
          {q.author
            ? t('library.filterValue', { name: t('ebooks.author'), value: q.author })
            : t('ebooks.author')}
        </SelectMenu>
        {facets.data && (facets.data.hidden > 0 || q.hidden) && (
          <button
            type="button"
            className={`chip-btn ${q.hidden ? 'on' : ''}`}
            aria-pressed={!!q.hidden}
            // Another list, with its own kinds and authors.
            onClick={() => set({ ...NO_FILTERS, hidden: q.hidden ? undefined : 'true' })}
          >
            {q.hidden && <Icon name="check" size={16} />}
            {t('ebooks.hidden')} <span className="muted">{facets.data.hidden}</span>
          </button>
        )}
        {q.q && (
          <button
            type="button"
            className="input-chip"
            aria-label={t('library.removeFilter', { filter: `“${q.q}”` })}
            onClick={() => set({ q: undefined })}
          >
            “{q.q}”
            <Icon name="x" size={14} />
          </button>
        )}
        {filtered && list.isSuccess && (
          <span className="muted small" role="status">
            {t(total === 1 ? 'ebooks.found.one' : 'ebooks.found.other', { n: total })}
          </span>
        )}
        <span className="grow" />
        <SelectMenu
          name={t('library.sort')}
          items={EBOOK_SORTS.map((k) => ({ value: k, label: t(`library.sort.${k}`) }))}
          value={q.sort!}
          align="end"
          onChange={(v) => set({ sort: v === 'title' ? undefined : v })}
        >
          <Icon name="sort" size={16} />
          {t('library.sortBy', { field: t(`library.sort.${q.sort}`) })}
        </SelectMenu>
        <div className="seg" role="group" aria-label={t('library.view')}>
          {(['grid', 'table'] as const).map((v) => (
            <button
              key={v}
              className={view === v ? 'on' : ''}
              aria-pressed={view === v}
              onClick={() => setView(v)}
            >
              <Icon name={v === 'grid' ? 'grid' : 'list'} size={16} />
              {t(v === 'grid' ? 'library.viewCovers' : 'library.viewTable')}
            </button>
          ))}
        </div>
      </div>

      {list.isPending && <GridSkeleton />}
      {list.isError && (
        <ErrorState
          compact={items.length > 0}
          message={t('library.loadError')}
          error={list.error}
          onRetry={() => void list.refetch()}
        />
      )}
      {list.isSuccess && !items.length && (
        <EmptyState
          icon="search"
          title={t('library.noMatchesTitle')}
          text={t('library.noMatchesText')}
          action={
            <button className="btn" onClick={clear}>
              {t('library.clearFilters')}
            </button>
          }
        />
      )}
      {view === 'grid' ? (
        <div className={`grid ${stale ? 'stale' : ''}`} aria-busy={stale}>
          {items.map((b) => (
            <div key={b.id} className="card">
              <div className="cover-wrap">
                <button
                  type="button"
                  className="cover-open"
                  // The text below opens it too: once is enough for the keyboard and screen readers.
                  tabIndex={-1}
                  aria-hidden
                  onClick={() => setParams({ ebook: b.id })}
                >
                  <Cover
                    assetId={b.coverAssetId}
                    title={b.title}
                    authors={b.authors}
                    seed={b.id}
                    decorative
                  />
                </button>
                <FavoriteButton book={b} onToggle={() => mark.favorite(b)} />
              </div>
              <button type="button" className="card-text" onClick={() => setParams({ ebook: b.id })}>
                <span className="t">{b.title}</span>
                <span className="a">{b.authors.join(', ') || ' '}</span>
                <Formats book={b} />
              </button>
            </div>
          ))}
        </div>
      ) : (
        items.length > 0 && (
          <table className={`tbl ${stale ? 'stale' : ''}`} aria-busy={stale}>
            <thead>
              <tr>
                <th>{t('book.title')}</th>
                <th>{t('ebooks.formats')}</th>
                <th>{t('ebooks.addedOn')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((b) => (
                // The title is the row's control; the rest of the row does the same for the mouse.
                <tr key={b.id} onClick={() => setParams({ ebook: b.id })}>
                  <td>
                    <div className="title-line">
                      <button type="button" className="linklike">
                        <b>{b.title}</b>
                      </button>
                      <FavoriteButton book={b} inline onToggle={() => mark.favorite(b)} />
                    </div>
                    <div className="authors">{b.authors.join(', ')}</div>
                  </td>
                  <td>
                    <Formats book={b} />
                  </td>
                  <td className="muted">{fmtDate(b.addedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      )}
      {list.hasNextPage && (
        <div className="more">
          <button
            className="btn"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          >
            {list.isFetchingNextPage
              ? t('common.loading')
              : t('library.loadMore', { n: total - items.length })}
          </button>
        </div>
      )}
    </>
  );
}

function FavoriteButton({
  book,
  inline,
  onToggle,
}: {
  book: EbookDTO;
  inline?: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className={`favorite ${inline ? 'inline' : ''} ${book.favorite ? 'on' : ''}`}
      aria-pressed={book.favorite}
      aria-label={t(book.favorite ? 'favorites.remove' : 'favorites.add')}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      <Icon name="heart" size={inline ? 15 : 16} />
    </button>
  );
}

function Formats({ book }: { book: EbookDTO }) {
  const { t } = useI18n();
  return (
    <span className="formats">
      {book.formats.map((f) => (
        <span key={f.format} className={`badge ${f.kind === 'audiobook' ? 'accent' : ''}`}>
          {f.format.toUpperCase()}
        </span>
      ))}
      {book.paper && <span className="badge paper">{t('ebooks.paper')}</span>}
    </span>
  );
}

/** One book in the right-hand panel (?ebook=<id>), with what opens it in Drive. */
function EbookPanel() {
  const { t } = useI18n();
  const { params } = useLocation();
  const id = params.get('ebook');
  const book = useQuery({
    queryKey: [...keys.ebooks, 'one', id],
    queryFn: () => api.ebook(id!),
    enabled: !!id,
  });
  const b = id ? book.data : undefined;
  const titleId = useId();
  useDocumentTitle(b?.title, 1);
  const [dialog, setDialog] = useState<'edit' | 'cover' | null>(null);
  // Going back with a dialog open closes the book too: it must not reopen with the next one.
  useEffect(() => setDialog(null), [id]);
  const cover = useEbookCover(b);
  const mark = useEbookMarks();
  const close = () => setParams({ ebook: undefined });
  const about: [string, string | number | null | undefined][] = [
    [t('book.publisher'), b?.publisher],
    [t('book.year'), b?.publishedYear],
    [t('book.language'), b?.language && langName(b.language)],
    ['ISBN', b?.isbn13 && formatIsbn(b.isbn13)],
  ];

  return (
    <SidePanel open={!!id} onClose={close} label={t('ebooks.panel')} labelledBy={b ? titleId : undefined}>
      {!b && (
        <div className="pad">
          {book.isError ? (
            <ErrorState error={book.error} onRetry={() => void book.refetch()} />
          ) : (
            <LoadingState />
          )}
          <button className="icon-btn x" onClick={close} aria-label={t('common.close')}>
            <Icon name="x" />
          </button>
        </div>
      )}
      {b && (
        <>
          <div className="dh">
            <CoverButton key={b.id} src={b.coverAssetId && coverUrl(b.coverAssetId, 'full')} title={b.title}>
              <Cover
                key={b.coverAssetId}
                assetId={b.coverAssetId}
                title={b.title}
                authors={b.authors}
                seed={b.id}
                sizes="150px"
                decorative
              />
            </CoverButton>
            <div className="grow">
              <h2 id={titleId}>{b.title}</h2>
              {b.subtitle && <div className="subt">{b.subtitle}</div>}
              <div className="authors">
                {b.authors.length
                  ? b.authors.map((a, i) => (
                      <span key={a}>
                        {i > 0 && ', '}
                        <button
                          type="button"
                          className="linklike"
                          onClick={() => setParams({ ...NO_FILTERS, ebook: undefined, author: a })}
                        >
                          {a}
                        </button>
                      </span>
                    ))
                  : t('book.unknownAuthor')}
              </div>
              {b.series && (
                <div className="muted small">
                  {t('drawer.series', {
                    series: b.seriesIndex === null ? b.series : `${b.series} · ${b.seriesIndex}`,
                  })}
                </div>
              )}
              <div className="actions tight">
                <button
                  className={`btn sm ${b.favorite ? 'primary' : ''}`}
                  aria-pressed={b.favorite}
                  onClick={() => void mark.favorite(b)}
                >
                  <Icon name="heart" size={15} /> {t(b.favorite ? 'favorites.remove' : 'favorites.add')}
                </button>
                <button className="btn sm" onClick={() => setDialog('edit')}>
                  <Icon name="edit" size={15} /> {t('drawer.editBook')}
                </button>
                <button className="btn sm" onClick={() => setDialog('cover')}>
                  <Icon name="image" size={15} /> {t('covers.change')}
                </button>
                {b.ownerFields.includes('coverAssetId') && (
                  <button className="btn sm ghost" onClick={() => void cover.useFile()}>
                    {t('ebooks.useFileCover')}
                  </button>
                )}
                <button
                  className="btn sm ghost"
                  onClick={() => void mark.hidden(b).then((ok) => ok && !b.hidden && close())}
                >
                  {t(b.hidden ? 'ebooks.show' : 'ebooks.hide')}
                </button>
              </div>
            </div>
            <button className="icon-btn x" onClick={close} aria-label={t('common.close')}>
              <Icon name="x" />
            </button>
          </div>
          <section className="sec">
            <h3>{t('ebooks.formats')}</h3>
            <ul className="list">
              {b.formats.map((f) => (
                <li key={f.format}>
                  <span>
                    <b>{f.format.toUpperCase()}</b>{' '}
                    <span className="muted small">
                      {t(`ebooks.kindOne.${f.kind}`)} · {fmtBytes(f.size)}
                    </span>
                  </span>
                  {f.link && (
                    <a className="btn sm" href={f.link} target="_blank" rel="noreferrer">
                      <Icon name="expand" size={14} /> {t('ebooks.open')}
                      <span className="sr-only"> ({f.format.toUpperCase()})</span>
                    </a>
                  )}
                </li>
              ))}
              {b.paper && (
                <li>
                  <span>
                    <b>{t('ebooks.alsoPaper')}</b>{' '}
                    <span className="muted small">{t('ebooks.inLibrary')}</span>
                  </span>
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => navigate(`/?book=${encodeURIComponent(b.paper!)}`)}
                  >
                    {t('ebooks.seePaper')}
                  </button>
                </li>
              )}
            </ul>
          </section>
          <section className="sec">
            <dl className="kv">
              {about.map(
                ([label, value]) =>
                  value && (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  ),
              )}
              {b.folderPath && (
                <div>
                  <dt>{t('ebooks.folder')}</dt>
                  <dd>{b.folderPath}</dd>
                </div>
              )}
              <div>
                <dt>{t('ebooks.addedOn')}</dt>
                <dd>{fmtDate(b.addedAt)}</dd>
              </div>
            </dl>
            <Notes
              key={b.id}
              label={t('ebooks.notes')}
              empty={t('ebooks.noNotes')}
              value={b.notes}
              onSave={(n) => mark.notes(b, n)}
            />
          </section>
          {dialog === 'edit' && <EbookForm key={b.id} book={b} onClose={() => setDialog(null)} />}
          {dialog === 'cover' && <EbookCoverDialog key={b.id} book={b} onClose={() => setDialog(null)} />}
        </>
      )}
    </SidePanel>
  );
}
