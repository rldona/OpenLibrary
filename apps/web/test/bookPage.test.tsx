import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../src/App';
import { axeViolations, renderUi } from './render';

const T = '2026-01-01T00:00:00.000Z';
const WORK = {
  ...{ id: 'w1', version: 1, createdAt: T, updatedAt: T, title: '1984', subtitle: null },
  ...{ authors: ['George Orwell'], subjects: ['Dystopia'], description: null, series: null },
  ...{ seriesIndex: null, favorite: false },
};
const copy = (id: string, over: object = {}) => ({
  ...{ id, version: 3, createdAt: T, updatedAt: T, editionId: 'e1', code: `LIB-${id}`, locationId: 's1' },
  ...{ locationPath: ['Study', 'Shelf 1'], condition: 'good', acquiredOn: null, priceCents: null },
  ...{ priceCurrency: 'EUR', notes: '', status: 'active', retiredReason: null, retiredOn: null },
  ...over,
});
const edition = (id: string, over: object = {}) => ({
  ...{ id, version: 1, createdAt: T, updatedAt: T, workId: 'w1', isbn13: null, isbn10: null },
  ...{ publisher: 'Debolsillo', publishedYear: 2013, language: null, pages: 300, format: null },
  ...{ coverAssetId: null, metadataStatus: 'complete', metadataSource: null, copies: [] as object[] },
  ...over,
});
const item = (n: number, title: string) => ({
  ...{ editionId: `e${n}`, workId: `w${n}`, title, subtitle: null, authors: ['George Orwell'], subjects: [] },
  ...{ publisher: null, publishedYear: null, language: null, isbn13: null, coverAssetId: null, pages: 200 },
  ...{ metadataStatus: 'complete', editionCount: 1, lastAcquiredOn: null, readingStatus: 'pending' },
  ...{ favorite: false, rating: null },
  copies: [{ id: 'c1', code: 'LIB-c1', version: 3, locationId: 's1', locationPath: ['Study', 'Shelf 1'] }],
});
const place = (id: string, parentId: string | null, name: string, kind: string, n: number) => ({
  ...{ id, version: 1, createdAt: T, updatedAt: T, parentId, kind, name, notes: null, position: 0 },
  ...{ copyCount: n, directCount: parentId ? n : 0 },
});

let editions: ReturnType<typeof edition>[];
let ebooks: object[];
let patches: { path: string; body: unknown }[];

beforeEach(() => {
  editions = [edition('e1', { copies: [copy('c1')] })];
  ebooks = [];
  patches = [];
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input.replace('/api/v1', ''), 'http://x');
      const path = url.pathname;
      if (init.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as { fields: { locationId: string | null } };
        patches.push({ path, body });
        editions = [
          edition('e1', {
            copies: [copy('c1', { ...body.fields, locationPath: ['Study', 'Shelf 2'], version: 4 })],
          }),
        ];
      }
      const detail = { work: WORK, editions, readings: [], readingStatus: 'pending', quotes: [] };
      const items = [item(1, '1984'), item(2, 'Animal Farm')];
      const body =
        path === '/works/w1' || path === '/copies/c1'
          ? detail
          : path === '/library'
            ? { items, total: 2, tookMs: 1 }
            : path === '/locations'
              ? {
                  items: [
                    place('r1', null, 'Study', 'room', 2),
                    place('s1', 'r1', 'Shelf 1', 'shelf', 2),
                    place('s2', 'r1', 'Shelf 2', 'shelf', 0),
                  ],
                  unassigned: 0,
                }
              : path === '/ebooks' && url.searchParams.get('work') === 'w1'
                ? { items: ebooks, total: ebooks.length }
                : { items: [], total: 0, subjects: [], languages: [] };
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, '', '/');
});

const open = async (url = '/?book=w1') => {
  history.replaceState(null, '', url);
  renderUi(<App />);
  await screen.findByRole('heading', { level: 1, name: '1984' });
};

describe('book page', () => {
  it('opens over the library and goes back to it as it was', async () => {
    renderUi(<App />);
    const card = (await screen.findAllByRole('button', { name: /1984/ }))[0]!;
    card.focus();
    await userEvent.click(card);
    expect(await screen.findByRole('heading', { level: 1, name: '1984' })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1, name: 'Library' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Book details' }));
    await waitFor(() => expect(document.title).toContain('1984'));
    await userEvent.click(screen.getByRole('button', { name: 'Library' }));
    expect(location.search).toBe('');
    expect(screen.getByRole('heading', { level: 1, name: 'Library' })).toBeTruthy();
    expect(document.activeElement).toBe(card);
  });

  it('shows the book on its shelf and what its record lacks', async () => {
    await open();
    expect(await screen.findByRole('heading', { name: 'Study › Shelf 1' })).toBeTruthy();
    const shelf = within(await screen.findByRole('group', { name: 'Its shelf' }));
    expect(shelf.getByRole('button', { name: /^1984/ }).getAttribute('aria-current')).toBe('true');
    expect(shelf.getByRole('button', { name: /Animal Farm/ }).getAttribute('aria-current')).toBeNull();
    expect(screen.getByText('Missing: language.')).toBeTruthy();
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('moves the copy with one press, and undoes it', async () => {
    await open();
    await userEvent.click(await screen.findByRole('button', { name: 'Move' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Where does/ }));
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'Shelf 1' }).disabled).toBe(true);
    expect(await axeViolations(document.body)).toEqual([]);
    await userEvent.click(dialog.getByRole('button', { name: 'Shelf 2' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(patches).toEqual([
        { path: '/copies/c1', body: { baseVersion: 3, fields: { locationId: 's2' } } },
        { path: '/copies/c1', body: { baseVersion: 4, fields: { locationId: 's1' } } },
      ]),
    );
  });

  it('searches the author in the library', async () => {
    await open();
    await userEvent.click(screen.getByRole('link', { name: 'George Orwell' }));
    expect(location.search).toBe('?q=George%20Orwell');
    expect(await screen.findByRole('heading', { level: 1, name: 'Library' })).toBeTruthy();
  });

  it('switches between editions', async () => {
    editions.push(edition('e9', { publisher: 'Destino', copies: [] }));
    await open();
    expect(screen.getByRole('tabpanel')).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: /Destino/ }));
    expect(location.search).toBe('?book=w1&ed=e9');
    expect(screen.getByText('No active copies of this edition left.')).toBeTruthy();
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('goes to the ebook of a book on paper, and says nothing when there is none', async () => {
    ebooks = [{ id: 'b1', title: '1984', formats: [{ format: 'epub' }, { format: 'm4b' }] }];
    await open();
    expect(await screen.findByRole('heading', { name: 'Also digital' })).toBeTruthy();
    expect(screen.getByText('EPUB · M4B')).toBeTruthy();
    await act(async () => screen.getByRole('button', { name: 'See the ebook' }).click());
    expect(location.pathname + location.search).toBe('/ebooks?ebook=b1');
  });
});
