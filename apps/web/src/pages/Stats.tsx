import { useId, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { CountBy, StatsDTO } from '@openlibrary/contracts/client';
import { api } from '../api';
import { Link } from '../components/link';
import { EmptyState, ErrorState, LoadingState } from '../components/states';
import { Cover } from '../components/ui';
import { fmtPrice, langName } from '../lib/format';
import { keys } from '../lib/queries';
import { openBook } from '../lib/router';
import { useI18n } from '../i18n';
import { stars } from './ReadingSection';

/** Years drawn in a chart by year: more would not fit on a phone. */
const YEARS = 10;
const BEST = 5;

const useCount = () => {
  const { t } = useI18n();
  return (key: string, n: number, params = {}) => t(`${key}.${n === 1 ? 'one' : 'other'}`, { n, ...params });
};

/** UC11: what was read this year, and then what the library is made of. What can be listed is a link. */
export function Stats() {
  const { t } = useI18n();
  const count = useCount();
  const q = useQuery({ queryKey: keys.stats, queryFn: api.stats });
  const s = q.data;
  const year = new Date().getFullYear();
  const read = s?.reading.byYear.find((y) => y.year === year)?.works ?? 0;
  const empty = !!s && !s.collection.copies && !s.collection.retiredCopies && !s.digital.books;
  return (
    <>
      <div className="vh">
        <div>
          <h1 tabIndex={-1}>
            {!s || empty
              ? t('nav.stats')
              : read
                ? count('stats.readIn', read, { year })
                : t('stats.readIn.none', { year })}
          </h1>
          {s && !empty && (
            <p className="sub">
              {[
                count('stats.onPaper', s.collection.works),
                s.digital.books > 0 &&
                  count('stats.digital', s.digital.books) +
                    (s.digital.alsoPaper ? ` (${t('stats.alsoPaper', { n: s.digital.alsoPaper })})` : ''),
                s.reading.pending > 0 && count('stats.unread', s.reading.pending),
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          )}
        </div>
      </div>
      {q.isPending && <LoadingState />}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      {empty && <EmptyState icon="book" title={t('stats.emptyTitle')} text={t('stats.emptyText')} />}
      {s && !empty && <Figures s={s} year={year} />}
    </>
  );
}

function Figures({ s, year }: { s: StatsDTO; year: number }) {
  const { t } = useI18n();
  const count = useCount();
  const c = s.collection;
  const r = s.reading;
  const d = s.digital;
  return (
    <div className="stats">
      <Years
        title={t('stats.readByYear')}
        until={year}
        rows={r.byYear.map((y) => ({
          year: y.year,
          n: y.works,
          note: `${count('stats.booksRead', y.works)} · ${t('stats.pages', { n: y.pages })}`,
        }))}
      />
      <Bars
        title={t('stats.subjects')}
        rows={s.subjects.map((x) => ({ ...bar(x), to: `/?subject=${encodeURIComponent(x.key)}` }))}
      />
      <BestRated />
      <Bars
        title={t('stats.authors')}
        rows={s.authors.map((x) => ({ ...bar(x), to: `/?q=${encodeURIComponent(x.key)}` }))}
      />
      <Facts
        title={t('stats.reading')}
        rows={[
          [t('reading.status.read'), r.read, '/?reading=read'],
          [t('reading.status.reading'), r.reading, '/?reading=reading'],
          [t('reading.status.pending'), r.pending, '/?reading=pending'],
          [t('stats.averageRating'), r.averageRating, '/?sort=rating'],
          [t('stats.finished'), r.finishedSessions],
          [t('stats.abandoned'), r.abandonedSessions],
        ]}
      />
      <Facts
        title={t('stats.collection')}
        rows={[
          [t('stats.works'), c.works, '/'],
          [t('stats.editions'), c.editions !== c.works && c.editions],
          [t('stats.copies'), c.copies !== c.works && c.copies],
          [t('stats.noPlace'), c.copiesWithoutLocation, '/locations'],
          [t('stats.toComplete'), c.provisionalEditions, '/?toComplete=1'],
          [t('stats.retired'), c.retiredCopies],
          [t('stats.value'), c.value.map((v) => fmtPrice(v.cents, v.currency)).join(' + ')],
          ...d.kinds.map((k) => [t(`ebooks.kind.${k.kind}`), k.count, '/ebooks'] as const),
          [t('nav.wishlist'), s.wishlistOpen, '/wishlist'],
        ]}
      />
      <Years
        title={t('stats.acquiredByYear')}
        until={year}
        rows={s.acquiredByYear.map((y) => ({
          year: y.year,
          n: y.copies,
          note: count('library.copies', y.copies),
        }))}
      />
      <Bars
        title={t('stats.languages')}
        rows={s.languages.map((x) => ({
          label: x.key ? langName(x.key) : t('stats.unknownLanguage'),
          n: x.count,
          to: x.key ? `/?lang=${encodeURIComponent(x.key)}` : undefined,
        }))}
      />
    </div>
  );
}

const bar = (x: CountBy) => ({ label: x.key, n: x.count });

/** Figures by name; those that are nothing are left out, and those that can be listed are links. */
function Facts({
  title,
  rows,
}: {
  title: string;
  rows: (readonly [name: string, value: number | string | null | false, to?: string])[];
}) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <dl className="facts">
        {rows
          .filter(([, v]) => v)
          .map(([name, v, to]) => (
            <div key={name}>
              <dt>{to ? <Link to={to}>{name}</Link> : name}</dt>
              <dd>{v}</dd>
            </div>
          ))}
      </dl>
    </section>
  );
}

function Chart({
  title,
  empty,
  children,
}: {
  title: string;
  empty: boolean;
  children: (id: string) => ReactNode;
}) {
  const { t } = useI18n();
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {empty ? <p className="muted">{t('stats.none')}</p> : children(id)}
    </section>
  );
}

/**
 * Columns by year, up to this one and with the empty years between them, each with its number on top. The
 * column is decoration: every item says its year and its number.
 */
function Years({
  title,
  until,
  rows,
}: {
  title: string;
  until: number;
  rows: { year: number; n: number; note: string }[];
}) {
  const { t } = useI18n();
  const last = Math.max(until, ...rows.map((r) => r.year));
  const first = Math.max(last - YEARS + 1, Math.min(last, ...rows.map((r) => r.year)));
  const shown = Array.from({ length: last - first + 1 }, (_, i) => {
    const year = first + i;
    return rows.find((r) => r.year === year) ?? { year, n: 0, note: '' };
  });
  const before = rows.filter((r) => r.year < first).reduce((n, r) => n + r.n, 0);
  const max = Math.max(1, ...shown.map((r) => r.n));
  return (
    <Chart title={title} empty={!rows.length}>
      {(id) => (
        <>
          <ul className="years" aria-labelledby={id}>
            {shown.map((r) => (
              <li key={r.year} title={r.note ? `${r.year}: ${r.note}` : undefined}>
                <b>{r.n}</b>
                <i aria-hidden style={{ height: `${(r.n / max) * 100}%` }} />
                <span>{r.year}</span>
              </li>
            ))}
          </ul>
          {before > 0 && <p className="muted small">{t('stats.before', { n: before, year: first })}</p>}
        </>
      )}
    </Chart>
  );
}

/** Horizontal bars relative to the largest value; the bar itself is decoration. */
function Bars({ title, rows }: { title: string; rows: { label: string; n: number; to?: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  return (
    <Chart title={title} empty={!rows.length}>
      {(id) => (
        <ul className="bars" aria-labelledby={id}>
          {rows.map((r) => {
            const row = (
              <>
                <span title={r.label}>{r.label}</span>
                <i aria-hidden>
                  <i style={{ width: `${(r.n / max) * 100}%` }} />
                </i>{' '}
                <b>{r.n}</b>
              </>
            );
            return (
              <li key={r.label}>
                {r.to ? (
                  <Link className="bar-row" to={r.to}>
                    {row}
                  </Link>
                ) : (
                  <span className="bar-row">{row}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Chart>
  );
}

function BestRated() {
  const { t } = useI18n();
  const q = useQuery({
    queryKey: [...keys.library, 'best'],
    // Two editions of a work share its rating: a few more are asked for, to show each work once.
    queryFn: () => api.library({ sort: 'rating', limit: BEST * 3 }),
  });
  if (!q.data) return null;
  const best = [
    ...new Map(q.data.items.filter((it) => it.rating).map((it) => [it.workId, it] as const)).values(),
  ].slice(0, BEST);
  return (
    <Chart title={t('stats.best')} empty={!best.length}>
      {(id) => (
        <ul className="best" aria-labelledby={id}>
          {best.map((it) => (
            <li key={it.workId}>
              <button type="button" onClick={() => openBook(it.workId, it.editionId)}>
                <Cover
                  assetId={it.coverAssetId}
                  title={it.title}
                  authors={it.authors}
                  seed={it.editionId}
                  decorative
                />
                <span>
                  <b>{it.title}</b>
                  <span className="muted small">{it.authors.join(', ')}</span>
                </span>
                <span role="img" aria-label={t('rating.value', { n: it.rating!, max: 5 })}>
                  {stars(it.rating!)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Chart>
  );
}
