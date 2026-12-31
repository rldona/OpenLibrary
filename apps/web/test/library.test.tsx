import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LibraryItem, LibraryQuery } from '@openlibrary/contracts/client';
import { api } from '../src/api';
import { spineWidth } from '../src/components/spines';
import { Library } from '../src/pages/Library';
import { axeViolations, renderUi } from './render';

const item = (title: string, extra: Partial<LibraryItem> = {}): LibraryItem => ({
  editionId: `e-${title}`,
  workId: `w-${title}`,
  title,
  subtitle: null,
  authors: ['Ana Ruiz'],
  subjects: [],
  publisher: null,
  publishedYear: null,
  language: 'es',
  isbn13: null,
  coverAssetId: null,
  metadataStatus: 'complete',
  editionCount: 1,
  copies: [{ id: `c-${title}`, code: 'OL-1', version: 1, locationId: null, locationPath: [] }],
  lastAcquiredOn: null,
  pages: 300,
  readingStatus: 'pending',
  favorite: false,
  rating: null,
  ...extra,
});
const dune = item('Dune', { readingStatus: 'reading' });
const niebla = item('Niebla');

const page = () => (
  <main>
    <Library onAdd={vi.fn()} />
  </main>
);

let totals: { reading: LibraryItem[]; unplaced: number; incomplete: number; coverless: number };
beforeEach(() => {
  localStorage.clear();
  history.replaceState(null, '', '/');
  totals = { reading: [dune], unplaced: 2, incomplete: 0, coverless: 1 };
  vi.spyOn(api, 'locations').mockResolvedValue({ items: [], unassigned: 0 });
  vi.spyOn(api, 'facets').mockResolvedValue({ subjects: [], languages: [] });
  vi.spyOn(api, 'library').mockImplementation((q: LibraryQuery) => {
    const answer = (items: LibraryItem[], total = items.length) =>
      Promise.resolve({ items, total, tookMs: 1 });
    if (q.limit !== 1) return answer([dune, niebla]);
    if (q.reading) return answer(totals.reading);
    if (q.location === 'none') return answer([], totals.unplaced);
    if (q.provisional) return answer([], totals.incomplete);
    return answer([], totals.coverless);
  });
});

describe('library', () => {
  it('starts with the book being read and only what is left to do', async () => {
    renderUi(page());
    const now = within(await screen.findByRole('region', { name: 'Now' }));
    expect(now.getByRole('heading', { name: 'Dune' })).toBeTruthy();
    expect(now.getByText('2 books without a place')).toBeTruthy();
    expect(now.getByText('1 book without a cover')).toBeTruthy();
    expect(now.queryByText(/incomplete/)).toBeNull();
    expect(await axeViolations(document.body)).toEqual([]);

    await userEvent.click(now.getByText('2 books without a place'));
    expect(location.pathname).toBe('/locations');
  });

  it('leaves the summary out while filtering', async () => {
    renderUi(page());
    await screen.findByRole('region', { name: 'Now' });
    await userEvent.click(screen.getByRole('button', { name: 'Favorites' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Now' })).toBeNull());
  });

  it('proposes choosing a book when none is being read', async () => {
    totals = { reading: [], unplaced: 0, incomplete: 3, coverless: 0 };
    renderUi(page());
    await userEvent.click(await screen.findByRole('button', { name: 'Choose the next one' }));
    expect(location.search).toBe('?reading=pending');
  });

  it('shows the books by their spines, and remembers it', async () => {
    const { container, unmount } = renderUi(page());
    await userEvent.click(await screen.findByRole('button', { name: 'Spines' }));
    const wall = within(container.querySelector<HTMLElement>('.spine-wall')!);
    expect(wall.getAllByRole('button')).toHaveLength(2);
    expect(await axeViolations(document.body)).toEqual([]);
    await userEvent.click(wall.getByRole('button', { name: 'Dune, Ana Ruiz, Reading' }));
    expect(location.search).toContain('book=w-Dune');
    unmount();

    history.replaceState(null, '', '/');
    const again = renderUi(page());
    await waitFor(() => expect(again.container.querySelector('.spine-wall')).toBeTruthy());
  });

  it('without books offers the ways to start instead of filters', async () => {
    vi.spyOn(api, 'library').mockResolvedValue({ items: [], total: 0, tookMs: 1 });
    renderUi(page());
    expect(await screen.findByRole('heading', { level: 1, name: 'Start with your home' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Filters' })).toBeNull();
    expect(await axeViolations(document.body)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Create the first room' }));
    expect(location.pathname + location.search).toBe('/locations?new=room');
  });

  it('a filter without books is not an empty library', async () => {
    vi.spyOn(api, 'library').mockResolvedValue({ items: [], total: 0, tookMs: 1 });
    history.replaceState(null, '', '/?reading=read');
    renderUi(page());
    await userEvent.click(await screen.findByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByRole('heading', { name: 'Start with your home' })).toBeTruthy();
  });

  it('draws a spine as thick as its pages, within limits', () => {
    expect(spineWidth(null)).toBe(34);
    expect(spineWidth(80)).toBe(30);
    expect(spineWidth(600)).toBe(45);
    expect(spineWidth(3000)).toBe(104);
  });
});
