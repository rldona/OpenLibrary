/** On top of the unfiltered library: the book being read, and what is left to put in order. */
import { useQuery } from '@tanstack/react-query';
import type { LibraryQuery } from '@openlibrary/contracts/client';
import { api } from '../api';
import { Cover } from '../components/ui';
import { keys, shortPath, useLocations } from '../lib/queries';
import { navigate, openBook, setParams } from '../lib/router';
import { useI18n } from '../i18n';

/** The first book of a filter and how many it has (under `library`, so any change refreshes it). */
const useFirst = (filter: LibraryQuery) =>
  useQuery({
    queryKey: [...keys.library, 'first', filter],
    queryFn: () => api.library({ ...filter, limit: 1 }),
  });

export function LibraryNow() {
  const { t } = useI18n();
  const locs = useLocations();
  const reading = useFirst({ reading: 'reading' });
  const unplaced = useFirst({ location: 'none' });
  const incomplete = useFirst({ provisional: true });
  const coverless = useFirst({ cover: 'none' });

  const queries = [reading, unplaced, incomplete, coverless];
  // All at once, so the page moves only once. A failure is the list's to tell: this is only a summary.
  if (queries.some((q) => !q.data)) return null;

  const book = reading.data!.items[0];
  const others = reading.data!.total - 1;
  const todo = [
    { key: 'unplaced', n: unplaced.data!.total, go: () => navigate('/locations') },
    { key: 'incomplete', n: incomplete.data!.total, go: () => setParams({ toComplete: '1' }) },
    { key: 'coverless', n: coverless.data!.total, go: () => navigate('/covers') },
  ].filter((x) => x.n > 0);
  if (!book && !todo.length) return null;

  const where = book?.copies[0]?.locationId ? shortPath(book.copies[0].locationPath, locs.data) : '';
  return (
    <section className="now" aria-label={t('now.title')}>
      {book ? (
        <div className="now-reading">
          <button
            type="button"
            className="cover-open ribbon"
            aria-label={book.title}
            onClick={() => openBook(book.workId, book.editionId)}
          >
            <Cover
              assetId={book.coverAssetId}
              title={book.title}
              authors={book.authors}
              seed={book.editionId}
              decorative
            />
          </button>
          <div>
            <p className="muted small">{t('now.reading')}</p>
            <h2>{book.title}</h2>
            <p className="muted small">{[book.authors.join(', '), where].filter(Boolean).join(' · ')}</p>
            <div className="actions tight">
              <button
                type="button"
                className="btn primary"
                onClick={() => openBook(book.workId, book.editionId)}
              >
                {t('now.open')}
              </button>
              {others > 0 && (
                <button type="button" className="btn" onClick={() => setParams({ reading: 'reading' })}>
                  {t(others === 1 ? 'now.others.one' : 'now.others.other', { n: others })}
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="now-reading">
          <div>
            <h2>{t('now.nothing')}</h2>
            <div className="actions tight">
              <button type="button" className="btn primary" onClick={() => setParams({ reading: 'pending' })}>
                {t('now.choose')}
              </button>
            </div>
          </div>
        </div>
      )}
      <div className="now-todo">
        <h2>{t('now.todo')}</h2>
        {todo.map((x) => (
          <button key={x.key} type="button" onClick={x.go}>
            <span>{t(`now.${x.key}.${x.n === 1 ? 'one' : 'other'}`, { n: x.n })}</span>
            <b>{t(`now.${x.key}.action`)}</b>
          </button>
        ))}
        {!todo.length && <p className="muted">{t('now.done')}</p>}
      </div>
    </section>
  );
}
