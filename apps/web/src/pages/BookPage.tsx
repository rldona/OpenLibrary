/**
 * The page of a book (?book=<work>&ed=<edition>), over the view it was opened from: its cover and title with
 * the reading status, where it stands among its neighbours, its quotes, and its record.
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import {
  formatIsbn,
  type CopyDTO,
  type EditionDTO,
  type LibraryItem,
  type LibraryPage,
  type WorkDetail,
  type WorkDTO,
} from '@openlibrary/contracts/client';
import { api, coverUrl, errorText } from '../api';
import { ChangeCoverDialog } from '../components/coverSearch';
import { CoverButton } from '../components/coverViewer';
import { ConfirmDialog } from '../components/dialog';
import { Link } from '../components/link';
import { useToast } from '../components/snackbar';
import { Spine } from '../components/spines';
import { ErrorState, LoadingState } from '../components/states';
import { bookLook, Cover, Icon } from '../components/ui';
import { useSetFavorite } from '../lib/favorite';
import { fmtDate, fmtList, fmtPrice, langName } from '../lib/format';
import {
  boardQuery,
  keys,
  shortPath,
  useDigital,
  useInvalidate,
  useLocations,
  useWork,
} from '../lib/queries';
import { closeBook, navigate, openBook, setParams, useLocation } from '../lib/router';
import { useDocumentTitle } from '../lib/title';
import { useCoverTone } from '../lib/tone';
import { useI18n } from '../i18n';
import { MoveCopy } from './MoveCopy';
import { QuotesSection } from './QuotesSection';
import { ReadingDetails, ReadingRating, ReadingStatus, useReading } from './ReadingSection';

export type BookActions = {
  editBook: (work: WorkDTO, edition: EditionDTO) => void;
  newEdition: (work: WorkDTO) => void;
  addCopy: (editionId: string, title: string) => void;
  editCopy: (copy: CopyDTO) => void;
  retireCopy: (copy: CopyDTO) => void;
};

/** `backTo`: the name of the view under the page. */
export function BookPage({ backTo, ...actions }: BookActions & { backTo: string }) {
  const { params } = useLocation();
  const { t } = useI18n();
  const workId = params.get('book');
  const work = useWork(workId);
  const listed = useListed(workId, params.get('ed'));
  useDocumentTitle(work.data?.work.title ?? listed?.title, 1);
  if (work.data?.editions.length)
    return (
      <Book
        key={work.data.work.id}
        data={work.data}
        editionId={params.get('ed')}
        backTo={backTo}
        actions={actions}
      />
    );
  if (listed && !work.isError) return <Preview item={listed} backTo={backTo} />;
  return (
    <div className="view">
      <BackButton to={backTo} />
      {work.isError ? (
        <ErrorState error={work.error} onRetry={() => void work.refetch()} />
      ) : (
        <LoadingState label={t('drawer.label')} />
      )}
    </div>
  );
}

/** The book as a list already loaded has it, if any. */
function useListed(workId: string | null, editionId: string | null): LibraryItem | undefined {
  const qc = useQueryClient();
  return useMemo(() => {
    if (!workId) return undefined;
    const lists = qc.getQueriesData<LibraryPage | InfiniteData<LibraryPage>>({ queryKey: keys.library });
    const found = lists
      .flatMap(([, d]) => (!d ? [] : 'pages' in d ? d.pages : [d]))
      .flatMap((p) => p.items.filter((it) => it.workId === workId));
    return found.find((it) => it.editionId === editionId) ?? (editionId ? undefined : found[0]);
  }, [qc, workId, editionId]);
}

/** The top of the page with what the list knows, while the rest arrives: opening a book answers at once. */
function Preview({ item, backTo }: { item: LibraryItem; backTo: string }) {
  const tone = useCoverTone(item.coverAssetId ? coverUrl(item.coverAssetId) : null);
  const look = bookLook(item.title, item.editionId);
  const [cloth, ink] = item.coverAssetId ? [tone, '#ffffff'] : [look.cloth, look.ink];
  return (
    <div aria-busy>
      <div className="book-hero" style={{ '--cloth': cloth, '--cover-ink': ink } as React.CSSProperties}>
        <div className="book-in">
          <div className="book-bar">
            <BackButton to={backTo} />
          </div>
          <div className="book-top">
            <div className={`book-cover ${item.readingStatus === 'reading' ? 'ribbon' : ''}`}>
              <Cover
                assetId={item.coverAssetId}
                title={item.title}
                authors={item.authors}
                provisional={item.metadataStatus === 'provisional'}
                seed={item.editionId}
                decorative
                eager
              />
            </div>
            <div className="book-title">
              <h1>{item.title}</h1>
              {item.subtitle && <p className="book-subtitle">{item.subtitle}</p>}
              <p className="book-authors">{item.authors.join(', ')}</p>
              {item.subjects.length > 0 && (
                <p className="book-subjects">
                  {item.subjects.map((subject) => (
                    <span key={subject}>{subject}</span>
                  ))}
                </p>
              )}
            </div>
            <div className="book-reading waiting" />
          </div>
        </div>
      </div>
      <LoadingState />
    </div>
  );
}

function BackButton({ to }: { to: string }) {
  return (
    <button type="button" className="btn ghost book-back" onClick={closeBook}>
      <Icon name="back" size={18} /> {to}
    </button>
  );
}

function Book({
  data,
  editionId,
  backTo,
  actions,
}: {
  data: WorkDetail;
  editionId: string | null;
  backTo: string;
  actions: BookActions;
}) {
  const { t } = useI18n();
  const { work } = data;
  const digital = useDigital(work.id);
  const toast = useToast();
  const invalidate = useInvalidate();
  const setFavorite = useSetFavorite();
  const id = useId();
  const [deleting, setDeleting] = useState(false);
  const [changingCover, setChangingCover] = useState(false);
  const [moving, setMoving] = useState<CopyDTO | null>(null);

  const eds = data.editions;
  const ed =
    eds.find((e) => e.id === editionId) ??
    eds.find((e) => e.copies.some((c) => c.status === 'active')) ??
    eds[0]!;
  const active = ed.copies.filter((c) => c.status === 'active');
  const retired = ed.copies.filter((c) => c.status === 'retired');
  const reading = useReading(data, active[0]);

  const tone = useCoverTone(ed.coverAssetId ? coverUrl(ed.coverAssetId) : null);
  const look = bookLook(work.title, ed.id);
  const [cloth, ink] = ed.coverAssetId ? [tone, '#ffffff'] : [look.cloth, look.ink];

  const facts = (
    [
      [t('book.publisher'), ed.publisher],
      [t('book.year'), ed.publishedYear],
      [t('book.language'), ed.language && langName(ed.language)],
      [t('book.pages'), ed.pages],
      [t('book.format'), ed.format],
      ['ISBN-13', ed.isbn13 && formatIsbn(ed.isbn13)],
      ['ISBN-10', ed.isbn10],
      [t('drawer.dataSource'), ed.metadataSource ?? t('drawer.manual')],
    ] as const
  ).filter(([, v]) => v);
  // The same four as the Android app's missingFields.
  const missing = [
    !work.authors.length && t('bookPage.missing.author'),
    !ed.publisher && t('bookPage.missing.publisher'),
    !ed.publishedYear && t('bookPage.missing.year'),
    !ed.language && t('bookPage.missing.language'),
  ].filter((x): x is string => !!x);

  async function reactivate(c: CopyDTO) {
    try {
      invalidate(await api.patchCopy(c.id, { baseVersion: c.version, fields: { status: 'active' } }));
      toast(t('drawer.restored', { code: c.code }));
    } catch (e) {
      toast(errorText(e, t), { kind: 'error' });
    }
  }

  /** Irreversible (the edition and its copies go for good): asked for with a destructive dialog. */
  async function removeEdition() {
    setDeleting(false);
    try {
      const r = await api.deleteEdition(ed.id);
      invalidate();
      toast(t('drawer.editionDeleted'));
      if (r.workDeleted) closeBook();
      else openBook(work.id);
    } catch (err) {
      toast(errorText(err, t), { kind: 'error' });
    }
  }

  return (
    <>
      <div className="book-hero" style={{ '--cloth': cloth, '--cover-ink': ink } as React.CSSProperties}>
        <div className="book-in">
          <div className="book-bar">
            <BackButton to={backTo} />
            <button
              type="button"
              className={`btn ${work.favorite ? 'loved' : ''}`}
              onClick={() => void setFavorite(work.id, !work.favorite)}
            >
              <Icon name="heart" size={16} /> {t(work.favorite ? 'favorites.remove' : 'favorites.add')}
            </button>
          </div>
          <div className="book-top">
            <div className={`book-cover ${data.readingStatus === 'reading' ? 'ribbon' : ''}`}>
              <CoverButton
                src={ed.coverAssetId ? coverUrl(ed.coverAssetId, 'full') : null}
                title={work.title}
              >
                <Cover
                  assetId={ed.coverAssetId}
                  title={work.title}
                  authors={work.authors}
                  provisional={ed.metadataStatus === 'provisional'}
                  seed={ed.id}
                  sizes="(max-width: 600px) 104px, 196px"
                />
              </CoverButton>
            </div>
            <div className="book-title">
              <h1>{work.title}</h1>
              {work.subtitle && <p className="book-subtitle">{work.subtitle}</p>}
              <p className="book-authors">
                {work.authors.length
                  ? work.authors.map((a, i) => (
                      <span key={a}>
                        {i > 0 && ', '}
                        <Link to={`/?q=${encodeURIComponent(a)}`}>{a}</Link>
                      </span>
                    ))
                  : t('book.unknownAuthor')}
              </p>
              {(work.subjects.length > 0 || work.series) && (
                <p className="book-subjects">
                  {work.series && <span>{t('drawer.series', { series: work.series })}</span>}
                  {work.subjects.map((s) => (
                    <Link key={s} to={`/?subject=${encodeURIComponent(s)}`}>
                      {s}
                    </Link>
                  ))}
                </p>
              )}
            </div>
            <div className="book-reading">
              <ReadingStatus reading={reading} />
              <ReadingRating reading={reading} />
            </div>
          </div>
        </div>
      </div>

      <div className="book-in">
        {eds.length > 1 && (
          <div className="book-tabs">
            <EditionTabs
              editions={eds}
              selected={ed.id}
              idPrefix={id}
              // Replaced, not pushed: switching editions does not fill the history.
              onSelect={(e) => setParams({ ed: e }, { replace: true })}
            />
          </div>
        )}
        <div
          className="book-cols"
          id={`${id}-edition`}
          role={eds.length > 1 ? 'tabpanel' : undefined}
          aria-labelledby={eds.length > 1 ? `${id}-tab-${ed.id}` : undefined}
        >
          <div>
            <Copies
              ed={ed}
              data={data}
              active={active}
              onMove={setMoving}
              onEdit={actions.editCopy}
              onRetire={actions.retireCopy}
            />
            {retired.length > 0 && (
              <section className="book-sec">
                <h2>{t('bookPage.retired')}</h2>
                {retired.map((c) => (
                  <div key={c.id} className="copy-row">
                    <div>
                      <b className="mono">{c.code}</b>
                      <p className="muted small">
                        {t(`retire.${c.retiredReason ?? 'other'}`)} · {fmtDate(c.retiredOn)}
                      </p>
                    </div>
                    <button type="button" className="btn sm" onClick={() => void reactivate(c)}>
                      {t('drawer.restore')}
                    </button>
                  </div>
                ))}
              </section>
            )}
            <QuotesSection data={data} />
          </div>
          <div>
            {!!digital.data?.items.length && (
              <section className="book-sec book-digital">
                <h2>{t('ebooks.alsoDigital')}</h2>
                {digital.data.items.map((b) => (
                  <div key={b.id} className="copy-row">
                    <div>
                      <b>{b.title}</b>
                      <p className="small">{b.formats.map((f) => f.format.toUpperCase()).join(' · ')}</p>
                    </div>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => navigate(`/ebooks?ebook=${encodeURIComponent(b.id)}`)}
                    >
                      {t('ebooks.seeDigital')}
                    </button>
                  </div>
                ))}
              </section>
            )}
            <ReadingDetails reading={reading} />
            <section className="book-sec">
              <div className="book-sec-head">
                <h2>{t('bookPage.record')}</h2>
                <button type="button" className="btn sm" onClick={() => actions.editBook(work, ed)}>
                  {t('drawer.editBook')}
                </button>
              </div>
              <dl className="facts">
                {facts.map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
              {(missing.length > 0 || ed.metadataStatus === 'provisional') && (
                <div className="book-missing">
                  <p>
                    {missing.length
                      ? t(missing.length === 1 ? 'bookPage.missing.one' : 'bookPage.missing.other', {
                          list: fmtList(missing),
                        })
                      : `${t('drawer.provisionalTitle')} ${t('drawer.provisionalText')}`}
                  </p>
                  <button type="button" className="btn primary" onClick={() => actions.editBook(work, ed)}>
                    {t('drawer.complete')}
                  </button>
                </div>
              )}
              {work.description && <p className="desc">{work.description}</p>}
            </section>
            <section className="book-sec book-actions">
              <button type="button" className="btn" onClick={() => setChangingCover(true)}>
                {t('covers.change')}
              </button>
              <button type="button" className="btn" onClick={() => actions.addCopy(ed.id, work.title)}>
                {t('drawer.addCopy')}
              </button>
              <button type="button" className="btn" onClick={() => actions.newEdition(work)}>
                {t('drawer.addEdition')}
              </button>
              <button type="button" className="btn ghost danger" onClick={() => setDeleting(true)}>
                {t('drawer.deleteEdition')}
              </button>
            </section>
          </div>
        </div>
      </div>

      {changingCover && (
        <ChangeCoverDialog
          book={{
            workId: work.id,
            editionId: ed.id,
            title: work.title,
            authors: work.authors,
            isbn13: ed.isbn13,
            language: ed.language,
            coverAssetId: ed.coverAssetId,
          }}
          onClose={() => setChangingCover(false)}
        />
      )}
      {moving && <MoveCopy copy={moving} title={work.title} onClose={() => setMoving(null)} />}
      {deleting && (
        <ConfirmDialog
          title={t('drawer.deleteEditionTitle')}
          text={t('drawer.deleteEditionConfirm')}
          confirmLabel={t('common.delete')}
          onCancel={() => setDeleting(false)}
          onConfirm={() => void removeEdition()}
        />
      )}
    </>
  );
}

function Copies({
  data,
  ed,
  active,
  onMove,
  onEdit,
  onRetire,
}: {
  data: WorkDetail;
  ed: EditionDTO;
  active: CopyDTO[];
  onMove: (c: CopyDTO) => void;
  onEdit: (c: CopyDTO) => void;
  onRetire: (c: CopyDTO) => void;
}) {
  const { t } = useI18n();
  const locs = useLocations();
  const only = active.length === 1 ? active[0]! : null;
  const placeOf = (c: CopyDTO) =>
    c.locationId ? shortPath(c.locationPath, locs.data) : t('copy.noLocationAssigned');
  const moveButton = (c: CopyDTO, kind: string) => (
    <button type="button" className={`btn ${kind}`} onClick={() => onMove(c)}>
      {t(c.locationId ? 'bookPage.move' : 'now.unplaced.action')}
    </button>
  );
  return (
    <section className="book-sec">
      <div className="book-sec-head">
        <div>
          <h2>{only ? placeOf(only) : t('bookPage.copies', { n: active.length })}</h2>
          {!active.length && <p className="muted">{t('drawer.noActiveCopies')}</p>}
        </div>
        {only && moveButton(only, 'primary')}
      </div>
      {only?.locationId && <Shelf data={data} ed={ed} locationId={only.locationId} />}
      {active.map((c) => (
        <div key={c.id} className="copy-row">
          <div>
            {!only && <b>{placeOf(c)}</b>}
            <p className="muted small">
              {[
                c.code,
                t(`condition.${c.condition}`),
                c.acquiredOn && `${t('copy.acquired')} ${fmtDate(c.acquiredOn)}`,
                c.priceCents != null && fmtPrice(c.priceCents, c.priceCurrency),
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {c.notes && <p className="note">{c.notes}</p>}
          </div>
          <div className="actions tight">
            {!only && moveButton(c, 'sm')}
            <button type="button" className="btn sm" onClick={() => onEdit(c)}>
              {t('bookPage.editCopy')}
            </button>
            <button type="button" className="btn sm ghost danger" onClick={() => onRetire(c)}>
              {t('drawer.retire')}
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}

/** The book on its board, pulled out a little among the ones next to it. */
function Shelf({ data, ed, locationId }: { data: WorkDetail; ed: EditionDTO; locationId: string }) {
  const { t } = useI18n();
  const row = useRef<HTMLDivElement>(null);
  const list = useQuery(boardQuery(locationId));
  const items = list.data?.items;
  useEffect(() => {
    const me = row.current?.querySelector<HTMLElement>('[aria-current]');
    if (me) row.current!.scrollLeft = me.offsetLeft - (row.current!.clientWidth - me.offsetWidth) / 2;
  }, [items, ed.id]);
  if (!items) return null;
  // On a very full board it may be past the ones asked for: it goes first.
  const here = items.some((it) => it.editionId === ed.id);
  const me = {
    ...{ workId: data.work.id, editionId: ed.id, title: data.work.title, authors: data.work.authors },
    ...{ pages: ed.pages, readingStatus: data.readingStatus },
  };
  return (
    <div className="case-frame book-shelf">
      <div className="board">
        <div className="board-books" ref={row} role="group" aria-label={t('bookPage.neighbours')}>
          {!here && <Spine item={me} current />}
          {items.map((it) => (
            <Spine key={it.editionId} item={it} current={it.editionId === ed.id} />
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * The editions of a work as tabs (WAI-ARIA tabs pattern): one tab stop, arrows move between them and
 * select, Home and End jump to the ends.
 */
function EditionTabs({
  editions,
  selected,
  idPrefix,
  onSelect,
}: {
  editions: EditionDTO[];
  selected: string;
  /** Tabs are `<prefix>-tab-<edition>`; the panel they control is `<prefix>-edition`. */
  idPrefix: string;
  onSelect: (id: string) => void;
}) {
  const { t } = useI18n();
  const list = useRef<HTMLDivElement>(null);
  const panelId = `${idPrefix}-edition`;
  const tabId = (id: string) => `${idPrefix}-tab-${id}`;
  function onKeyDown(e: KeyboardEvent) {
    const i = editions.findIndex((x) => x.id === selected);
    const next =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? (i + 1) % editions.length
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? (i - 1 + editions.length) % editions.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? editions.length - 1
              : -1;
    if (next < 0) return;
    e.preventDefault();
    const id = editions[next]!.id;
    onSelect(id);
    list.current?.querySelector<HTMLElement>(`[data-id="${id}"]`)?.focus();
  }
  return (
    <div className="tabs" role="tablist" aria-label={t('drawer.edition')} ref={list} onKeyDown={onKeyDown}>
      {editions.map((x) => (
        <button
          key={x.id}
          id={tabId(x.id)}
          data-id={x.id}
          role="tab"
          aria-selected={x.id === selected}
          aria-controls={panelId}
          tabIndex={x.id === selected ? 0 : -1}
          className={`tab ${x.id === selected ? 'on' : ''}`}
          onClick={() => onSelect(x.id)}
        >
          {x.publisher ?? t('book.noPublisher')} {x.publishedYear ?? ''} · {langName(x.language)}
        </button>
      ))}
    </div>
  );
}
