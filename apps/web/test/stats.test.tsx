import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { StatsDTO } from '@openlibrary/contracts/client';
import { Stats } from '../src/pages/Stats';
import { axeViolations, renderUi } from './render';

const YEAR = new Date().getFullYear();
const STATS: StatsDTO = {
  collection: {
    works: 13,
    editions: 13,
    copies: 17,
    retiredCopies: 0,
    copiesWithoutLocation: 5,
    provisionalEditions: 0,
    locations: 15,
    value: [],
  },
  reading: {
    read: 1,
    reading: 1,
    pending: 11,
    finishedSessions: 1,
    abandonedSessions: 0,
    averageRating: 4.5,
    byYear: [
      { year: YEAR, works: 2, pages: 464 },
      { year: YEAR - 2, works: 1, pages: 200 },
      { year: YEAR - 20, works: 3, pages: 900 },
    ],
  },
  acquiredByYear: [{ year: 2026, copies: 9 }],
  authors: [{ key: 'George Orwell', count: 2 }],
  subjects: [{ key: 'Dystopia', count: 3 }],
  languages: [{ key: 'es', count: 11 }],
  wishlistOpen: 2,
  digital: {
    books: 381,
    kinds: [
      { kind: 'ebook', count: 300 },
      { kind: 'pdf', count: 90 },
    ],
    alsoPaper: 1,
  },
};

const rated = (n: number, workId: string, title: string, rating: number | null) => ({
  ...{ editionId: `e${n}`, workId, title, subtitle: null, authors: ['Ana'], subjects: [], rating },
  ...{ publisher: null, publishedYear: null, language: null, isbn13: null, coverAssetId: null, pages: 200 },
  ...{ metadataStatus: 'complete', editionCount: 1, lastAcquiredOn: null, readingStatus: 'read' },
  ...{ favorite: false, copies: [] },
});
const ITEMS = [rated(1, 'w1', 'Dune', 5), rated(2, 'w1', 'Dune', 5), rated(3, 'w2', 'Zama', 4.5)];

const serve = (stats: StatsDTO, items: object[] = [...ITEMS, rated(4, 'w3', 'Babel', null)]) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const body = url.includes('/library') ? { items, total: items.length, tookMs: 1 } : stats;
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
const render = () =>
  renderUi(
    <main>
      <Stats />
    </main>,
  );

beforeEach(() => {
  history.replaceState(null, '', '/stats');
  serve(STATS);
});
afterEach(() => vi.unstubAllGlobals());

describe('Stats', () => {
  it('starts with this year, and gives every chart as a list and every figure by its name', async () => {
    render();
    expect(await screen.findByRole('heading', { level: 1, name: `2 books read in ${YEAR}` })).toBeTruthy();
    expect(
      screen.getByText('13 books on paper · 381 digital books (1 also on paper) · 11 not read yet'),
    ).toBeTruthy();
    // The years between are there, empty, and the ones that do not fit are summed up.
    const years = within(screen.getByRole('list', { name: 'Books read per year' })).getAllByRole('listitem');
    expect(years).toHaveLength(10);
    expect(years.slice(-3).map((li) => li.textContent)).toEqual([`1${YEAR - 2}`, `0${YEAR - 1}`, `2${YEAR}`]);
    expect(screen.getByText(`3 before ${YEAR - 9}`)).toBeTruthy();
    const copies = screen.getByText('Copies');
    expect(copies.tagName).toBe('DT');
    expect(copies.nextElementSibling?.textContent).toBe('17');
    // As many editions as works: said once.
    expect(screen.queryByText('Editions')).toBeNull();
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('leads to the books behind a figure', async () => {
    render();
    await userEvent.click(await screen.findByRole('link', { name: 'Dystopia 3' }));
    expect(location.pathname + location.search).toBe('/?subject=Dystopia');
    expect(screen.getByRole('link', { name: 'Copies without a place' }).getAttribute('href')).toBe(
      '/locations',
    );
    expect(screen.getByRole('link', { name: 'Ebooks' }).getAttribute('href')).toBe('/ebooks');
  });

  it('shows each of the best rated books once', async () => {
    render();
    const best = await screen.findByRole('list', { name: 'Best rated' });
    expect(
      within(best)
        .getAllByRole('button')
        .map((b) => b.querySelector('b')!.textContent),
    ).toEqual(['Dune', 'Zama']);
  });

  it('says so when there is nothing to count', async () => {
    serve(
      {
        ...STATS,
        collection: { ...STATS.collection, copies: 0 },
        digital: { books: 0, kinds: [], alsoPaper: 0 },
      },
      [],
    );
    render();
    expect(await screen.findByRole('heading', { name: 'No figures yet' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Statistics' })).toBeTruthy();
  });
});
