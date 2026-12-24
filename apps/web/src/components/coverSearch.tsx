/**
 * Other covers for a book, found on the Internet: the current one and the chosen one side by side, and the
 * covers to choose from, those of the same ISBN first. Nothing changes until "Use this cover".
 *  - `CoverSearch`: the dialog. What to do with the chosen cover is up to whoever opens it (the book form
 *    only previews it until it is saved).
 *  - `ChangeCoverDialog`: the same dialog for a book of the library; it saves the cover and offers "Undo".
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  SMALL_COVER_WIDTH,
  type CoverCandidate,
  type CoverSearchParams,
  type WorkDetail,
} from '@openlibrary/contracts/client';
import { api, coverUrl, errorText } from '../api';
import { useI18n } from '../i18n';
import { useInvalidate } from '../lib/queries';
import { DialogCancel, Modal } from './dialog';
import { useToast } from './snackbar';
import { BusyLabel, EmptyState, ErrorState, LoadingState } from './states';
import { Cover, Icon } from './ui';

export type CoverBook = {
  title: string;
  authors: string[];
  isbn13: string | null;
  language: string | null;
};
type Size = { w: number; h: number };

/** Some providers answer with a tiny blank picture instead of "there is none". */
const MIN_SIDE = 20;
const MAX_QUERY = 200;

export function CoverSearch({
  book,
  current,
  seed,
  onUse,
  onClose,
}: {
  book: CoverBook;
  /** The image the book has now, if any. */
  current: string | null;
  seed?: string;
  /** The dialog stays open, busy, until it settles; if it fails the message is shown and it stays open. */
  onUse: (cover: CoverCandidate) => Promise<void> | void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  // The box starts with what is being searched. Left as it is, the search uses all the book's data.
  const own = [book.title, book.authors[0]].filter(Boolean).join(' ').slice(0, MAX_QUERY);
  const [text, setText] = useState(own);
  const [asked, setAsked] = useState<string | null>(null);
  const [picked, setPicked] = useState<CoverCandidate | null>(null);
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  const [pickedSize, setPickedSize] = useState<{ url: string; size: Size | 'failed' } | null>(null);
  const [busy, setBusy] = useState(false);

  const query: CoverSearchParams = asked
    ? { q: asked, language: book.language ?? undefined }
    : {
        title: book.title.slice(0, MAX_QUERY),
        author: book.authors[0]?.slice(0, MAX_QUERY),
        isbn: book.isbn13 ?? undefined,
        language: book.language ?? undefined,
      };
  const search = useQuery({
    queryKey: ['covers', query],
    queryFn: () => api.covers(query),
    staleTime: 10 * 60_000,
    retry: false,
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const typed = text.trim();
    if (!typed) setText(own);
    const next = !typed || typed === own ? null : typed;
    // The same words again: try the providers once more.
    if (next === asked) void search.refetch();
    setAsked(next);
  }

  async function use() {
    if (!picked) return;
    setBusy(true);
    try {
      await onUse(picked);
    } catch (e) {
      toast(errorText(e, t), { kind: 'error' });
      setBusy(false);
    }
  }

  const found = (search.data?.candidates ?? []).filter((c) => !broken.has(c.url));
  const same = found.filter((c) => !!book.isbn13 && c.isbn13 === book.isbn13);
  const others = found.filter((c) => !same.includes(c));
  const failed = search.data?.errors.map((e) => e.split(':')[0]!) ?? [];
  const size = pickedSize && pickedSize.url === picked?.url ? pickedSize.size : null;

  const group = (title: string, covers: CoverCandidate[]) =>
    covers.length > 0 && (
      <section>
        <h3>{title}</h3>
        <ul className="cover-choices">
          {covers.map((c) => (
            <li key={c.url}>
              <Choice
                cover={c}
                selected={picked?.url === c.url}
                onPick={() => setPicked(c)}
                onBroken={() => setBroken((b) => new Set(b).add(c.url))}
              />
            </li>
          ))}
        </ul>
      </section>
    );

  return (
    <Modal
      title={t('covers.change')}
      onClose={onClose}
      wide
      footer={
        <>
          <DialogCancel>{t('common.cancel')}</DialogCancel>
          <button
            type="button"
            className="btn primary"
            disabled={busy || !size || size === 'failed'}
            onClick={() => void use()}
          >
            <BusyLabel busy={busy} busyText={t('common.saving')}>
              {t('covers.use')}
            </BusyLabel>
          </button>
        </>
      }
    >
      <div className="cover-search">
        <div className="cover-compare">
          <Side label={t('covers.current')} src={current}>
            <Cover title={book.title} authors={book.authors} seed={seed} />
          </Side>
          <Side
            key={picked?.url}
            label={t('covers.new')}
            src={picked?.url ?? null}
            preview={picked?.previewUrl}
            onSize={(s) => picked && setPickedSize({ url: picked.url, size: s })}
          >
            <div className="cover-slot" />
          </Side>
          <div className="cover-picked" aria-live="polite">
            {!picked && <span className="muted small">{t('covers.pick')}</span>}
            {picked && (
              <>
                <b>{picked.title}</b>
                <span className="muted small">{describe(picked, t)}</span>
                {size === 'failed' && <span className="small">{t('covers.loadFailed')}</span>}
                {size && size !== 'failed' && size.w < SMALL_COVER_WIDTH && (
                  <span className="small">{t('covers.smallHint')}</span>
                )}
              </>
            )}
          </div>
        </div>
        <div className="cover-found">
          <form role="search" className="cover-query" onSubmit={submit}>
            <input
              type="search"
              value={text}
              maxLength={MAX_QUERY}
              aria-label={t('covers.searchLabel')}
              placeholder={t('covers.searchLabel')}
              onChange={(e) => setText(e.target.value)}
            />
            <button className="btn" disabled={search.isFetching}>
              <Icon name="search" size={16} /> {t('covers.search')}
            </button>
          </form>
          {search.isFetching ? (
            <LoadingState label={t('covers.searching')} />
          ) : search.isError ? (
            <ErrorState compact error={search.error} onRetry={() => void search.refetch()} />
          ) : (
            <>
              {found.length === 0 && (
                <EmptyState
                  compact
                  icon="image"
                  title={t('covers.emptyTitle')}
                  text={t('covers.emptyText')}
                />
              )}
              {group(t('covers.sameEdition'), same)}
              {group(t(same.length ? 'covers.otherEditions' : 'covers.found'), others)}
              {failed.length > 0 && (
                <p className="muted small">
                  {t('covers.providersFailed', { names: failed.join(', ') })}{' '}
                  <button type="button" className="linklike" onClick={() => void search.refetch()}>
                    {t('common.retry')}
                  </button>
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

type T = ReturnType<typeof useI18n>['t'];
/** "Planeta, 2006 · Google Books", with "Ebook" when it is one. */
const describe = (c: CoverCandidate, t: T) =>
  [[c.publisher, c.publishedYear].filter(Boolean).join(', '), c.ebook ? t('covers.ebook') : '', c.source]
    .filter(Boolean)
    .join(' · ');

/** One of the two covers compared, with its size in pixels once it has loaded. */
function Side({
  label,
  src,
  preview,
  onSize,
  children,
}: {
  label: string;
  src: string | null;
  /** The same picture, small and already loaded, to show meanwhile. */
  preview?: string;
  onSize?: (size: Size | 'failed') => void;
  /** What to show without an image. */
  children: ReactNode;
}) {
  const { t } = useI18n();
  const [size, setSize] = useState<Size | 'failed' | null>(null);
  const done = (s: Size | 'failed') => {
    setSize(s);
    onSize?.(s);
  };
  return (
    <figure>
      {src && size !== 'failed' ? (
        <div className="cover img" aria-busy={!size}>
          {preview && !size && <img className="under" src={preview} alt="" />}
          <img
            src={src}
            alt=""
            onLoad={(e) => {
              const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
              done(Math.min(w, h) < MIN_SIDE ? 'failed' : { w, h });
            }}
            onError={() => done('failed')}
          />
        </div>
      ) : (
        children
      )}
      <figcaption>
        {label}
        {size && size !== 'failed' && (
          <span className="muted small">{t('covers.size', { w: size.w, h: size.h })}</span>
        )}
      </figcaption>
    </figure>
  );
}

function Choice({
  cover,
  selected,
  onPick,
  onBroken,
}: {
  cover: CoverCandidate;
  selected: boolean;
  onPick: () => void;
  onBroken: () => void;
}) {
  const { t } = useI18n();
  const about = describe(cover, t);
  return (
    <button
      type="button"
      className="cover-choice"
      aria-pressed={selected}
      aria-label={`${cover.title}. ${about}`}
      onClick={onPick}
    >
      <div className="cover img">
        <img
          src={cover.previewUrl}
          alt=""
          loading="lazy"
          decoding="async"
          onLoad={(e) => {
            const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
            if (Math.min(w, h) < MIN_SIDE) onBroken();
          }}
          onError={onBroken}
        />
      </div>
      <span className="small">{about}</span>
    </button>
  );
}

/** Changes the cover of a book of the library: the image is copied to the server, then the edition points to it. */
export function ChangeCoverDialog({
  book,
  onClose,
}: {
  book: CoverBook & { workId: string; editionId: string; coverAssetId: string | null };
  onClose: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const invalidate = useInvalidate();
  const editionOf = (d: WorkDetail) => d.editions.find((e) => e.id === book.editionId)!;

  async function setCover(from: WorkDetail, coverAssetId: string | null) {
    const { version } = editionOf(from);
    const after = await api.patchEdition(book.editionId, { baseVersion: version, fields: { coverAssetId } });
    invalidate(after);
    return after;
  }

  async function use(cover: CoverCandidate) {
    const asset = await api.fetchCover(cover.url);
    const before = await api.work(book.workId);
    const previous = editionOf(before).coverAssetId;
    const after = await setCover(before, asset.id);
    onClose();
    toast(t('covers.changed'), {
      action: {
        label: t('common.undo'),
        // The previous image is still on the server: covers are never overwritten.
        onAction: () =>
          void setCover(after, previous).catch((e: unknown) => toast(errorText(e, t), { kind: 'error' })),
      },
    });
  }

  return (
    <CoverSearch
      book={book}
      current={book.coverAssetId ? coverUrl(book.coverAssetId, 'full') : null}
      seed={book.editionId}
      onUse={use}
      onClose={onClose}
    />
  );
}
