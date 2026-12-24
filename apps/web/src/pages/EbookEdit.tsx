/**
 * Correcting an ebook: its data and its cover. The book comes from the files in Drive; what the owner changes
 * here stays, whatever the files say, until "Use the file's data".
 */
import { useId, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  normalizeIsbn,
  type EbookDTO,
  type EbookField,
  type EbookFields,
  type EbookMarks,
  type EbookPatch,
} from '@openlibrary/contracts/client';
import { api, coverUrl, errorText } from '../api';
import { CoverSearch } from '../components/coverSearch';
import { DialogCancel, Modal } from '../components/dialog';
import { LanguageSelect, useFieldError } from '../components/fields';
import { useToast } from '../components/snackbar';
import { BusyLabel } from '../components/states';
import { splitList } from '../lib/format';
import { keys } from '../lib/queries';
import { useI18n } from '../i18n';

/** Saves the correction and refreshes the panel and the list. */
function useSaveEbook() {
  const qc = useQueryClient();
  return async (id: string, patch: EbookPatch) => {
    const after = await api.patchEbook(id, patch);
    qc.setQueryData([...keys.ebooks, 'one', id], after);
    void qc.invalidateQueries({ queryKey: keys.ebooks });
    // The header counts the books on show.
    if (patch.fields?.hidden !== undefined) void qc.invalidateQueries({ queryKey: keys.ebookSource });
    return after;
  };
}

const LABELS: Record<Exclude<EbookField, 'coverAssetId'>, string> = {
  title: 'book.title',
  subtitle: 'book.subtitle',
  authors: 'book.authors',
  publisher: 'book.publisher',
  publishedYear: 'book.year',
  language: 'book.language',
  isbn13: 'ISBN',
  series: 'book.series',
  seriesIndex: 'ebooks.seriesIndex',
};
type DataField = keyof typeof LABELS;

const draftOf = (b: EbookDTO) => ({
  title: b.title,
  subtitle: b.subtitle ?? '',
  authors: b.authors.join('; '),
  publisher: b.publisher ?? '',
  publishedYear: b.publishedYear === null ? '' : String(b.publishedYear),
  language: b.language ?? '',
  isbn13: b.isbn13 ?? '',
  series: b.series ?? '',
  seriesIndex: b.seriesIndex === null ? '' : String(b.seriesIndex),
});
type Draft = ReturnType<typeof draftOf>;

export function EbookForm({ book, onClose }: { book: EbookDTO; onClose: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const save = useSaveEbook();
  const formId = useId();
  const [initial] = useState(() => draftOf(book));
  const [d, setD] = useState(initial);
  const [errors, setErrors] = useState<Partial<Record<DataField, string>>>({});
  const [busy, setBusy] = useState(false);
  const titleError = useFieldError(errors.title);
  const isbnError = useFieldError(errors.isbn13);
  const indexError = useFieldError(errors.seriesIndex);
  const changed = (Object.keys(d) as DataField[]).filter((k) => d[k].trim() !== initial[k].trim());
  const corrected = book.ownerFields.filter((k): k is DataField => k !== 'coverAssetId');
  const set = (k: keyof Draft, v: string) => {
    setD((x) => ({ ...x, [k]: v }));
    setErrors((e) => ({ ...e, [k]: undefined }));
  };

  async function run(patch: EbookPatch, done: string) {
    setBusy(true);
    try {
      await save(book.id, patch);
      onClose();
      toast(done);
    } catch (e) {
      toast(errorText(e, t), { kind: 'error' });
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const isbn = d.isbn13.trim() ? normalizeIsbn(d.isbn13) : null;
    const index = d.seriesIndex.trim() ? Number(d.seriesIndex.replace(',', '.')) : null;
    const wrong: typeof errors = {};
    if (!d.title.trim()) wrong.title = t('validation.titleRequired');
    if (isbn && !isbn.ok) wrong.isbn13 = t('form.isbnInvalid', { reason: t(`isbn.${isbn.reason}`) });
    if (index !== null && !(index >= 0 && index <= 100_000))
      wrong.seriesIndex = t('ebooks.seriesIndexInvalid');
    setErrors(wrong);
    const first = Object.keys(wrong)[0];
    if (first) return document.getElementById(`${formId}-${first}`)?.focus();
    if (!changed.length) return onClose();
    const values: Omit<EbookFields, 'coverAssetId'> = {
      title: d.title.trim(),
      subtitle: d.subtitle.trim() || null,
      authors: splitList(d.authors),
      publisher: d.publisher.trim() || null,
      publishedYear: d.publishedYear ? Number(d.publishedYear) : null,
      language: d.language || null,
      isbn13: isbn?.ok ? isbn.isbn13 : null,
      series: d.series.trim() || null,
      seriesIndex: index,
    };
    // Only what changed: the rest keeps following the files.
    const fields = Object.fromEntries(changed.map((k) => [k, values[k]]));
    void run({ fields }, t('form.updated'));
  }

  const text = (k: DataField, className?: string) => (
    <label className={className}>
      {t(LABELS[k])}
      <input value={d[k]} onChange={(e) => set(k, e.target.value)} />
    </label>
  );

  return (
    <Modal
      title={t('form.editTitle')}
      onClose={onClose}
      dirty={changed.length > 0 && !busy}
      footer={
        <>
          <span className="hint">{t('ebooks.editHint')}</span>
          <DialogCancel>{t('common.cancel')}</DialogCancel>
          <button className="btn primary" form={formId} disabled={busy}>
            <BusyLabel busy={busy} busyText={t('common.saving')}>
              {t('common.saveChanges')}
            </BusyLabel>
          </button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate>
        <div className="fgrid">
          <label className="span2">
            {t('book.title')} *
            <input
              id={`${formId}-title`}
              value={d.title}
              onChange={(e) => set('title', e.target.value)}
              required
              {...titleError.props}
            />
            {titleError.message}
          </label>
          {text('subtitle', 'span2')}
          <label className="span2">
            {t('book.authors')}
            <input
              value={d.authors}
              onChange={(e) => set('authors', e.target.value)}
              placeholder={t('form.separateWithSemicolon')}
            />
          </label>
          {text('publisher')}
          <label>
            {t('book.publishedYear')}
            <input
              value={d.publishedYear}
              onChange={(e) => set('publishedYear', e.target.value.replace(/\D/g, '').slice(0, 4))}
              inputMode="numeric"
            />
          </label>
          <LanguageSelect value={d.language} onChange={(v) => set('language', v)} />
          <label>
            ISBN
            <input
              id={`${formId}-isbn13`}
              className="mono"
              value={d.isbn13}
              onChange={(e) => set('isbn13', e.target.value)}
              inputMode="numeric"
              {...isbnError.props}
            />
            {isbnError.message}
          </label>
          {text('series')}
          <label>
            {t('ebooks.seriesIndex')}
            <input
              id={`${formId}-seriesIndex`}
              value={d.seriesIndex}
              onChange={(e) => set('seriesIndex', e.target.value)}
              inputMode="decimal"
              {...indexError.props}
            />
            {indexError.message}
          </label>
        </div>
      </form>
      {corrected.length > 0 && (
        <div className="ebook-corrected">
          <p className="muted small">
            {t('ebooks.corrected', { fields: corrected.map((k) => t(LABELS[k])).join(', ') })}
          </p>
          <button
            type="button"
            className="btn sm"
            disabled={busy}
            onClick={() => void run({ useFile: corrected }, t('ebooks.fileDataUsed'))}
          >
            {t('ebooks.useFileData')}
          </button>
        </div>
      )}
    </Modal>
  );
}

/** The owner's marks. Each answers whether it was saved; if not, the reason is on screen. */
export function useEbookMarks() {
  const { t } = useI18n();
  const toast = useToast();
  const save = useSaveEbook();

  async function set(id: string, fields: Partial<EbookMarks>): Promise<boolean> {
    try {
      await save(id, { fields });
      return true;
    } catch (e) {
      toast(errorText(e, t), { kind: 'error' });
      return false;
    }
  }
  return {
    favorite: (b: EbookDTO) => set(b.id, { favorite: !b.favorite }),
    notes: (b: EbookDTO, notes: string) => set(b.id, { notes }),
    /** Hides it, or shows it again; both can be undone. */
    hidden: async (b: EbookDTO) => {
      const ok = await set(b.id, { hidden: !b.hidden });
      if (ok)
        toast(t(b.hidden ? 'ebooks.shown' : 'ebooks.hiddenDone', { title: b.title }), {
          action: { label: t('common.undo'), onAction: () => void set(b.id, { hidden: b.hidden }) },
        });
      return ok;
    },
  };
}

/** Changes the cover for one found on the Internet, or goes back to the file's; both can be undone. */
export function useEbookCover(book: EbookDTO | undefined) {
  const { t } = useI18n();
  const toast = useToast();
  const save = useSaveEbook();

  async function change(patch: EbookPatch) {
    if (!book) return;
    const { id, coverAssetId, ownerFields } = book;
    // The previous image is still on the server: covers are never overwritten.
    const before: EbookPatch = ownerFields.includes('coverAssetId')
      ? { fields: { coverAssetId } }
      : { useFile: ['coverAssetId'] };
    await save(id, patch);
    toast(t('covers.changed'), {
      action: {
        label: t('common.undo'),
        onAction: () =>
          void save(id, before).catch((e: unknown) => toast(errorText(e, t), { kind: 'error' })),
      },
    });
  }
  return {
    set: (coverAssetId: string) => change({ fields: { coverAssetId } }),
    useFile: () =>
      change({ useFile: ['coverAssetId'] }).catch((e: unknown) => toast(errorText(e, t), { kind: 'error' })),
  };
}

export function EbookCoverDialog({ book, onClose }: { book: EbookDTO; onClose: () => void }) {
  const cover = useEbookCover(book);
  return (
    <CoverSearch
      book={book}
      current={book.coverAssetId ? coverUrl(book.coverAssetId, 'full') : null}
      seed={book.id}
      onUse={async (c) => {
        const asset = await api.fetchCover(c.url);
        await cover.set(asset.id);
        onClose();
      }}
      onClose={onClose}
    />
  );
}
