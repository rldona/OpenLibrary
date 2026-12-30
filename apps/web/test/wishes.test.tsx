import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { WishDTO } from '@openlibrary/contracts/client';
import { arrangeWishes, wishSortOf } from '../src/lib/wishes';
import { Wishlist } from '../src/pages/Wishlist';
import { axeViolations, renderUi } from './render';

const wish = (id: string, title: string, priority: WishDTO['priority'], createdAt: string): WishDTO => ({
  id,
  version: 1,
  title,
  authors: [],
  isbn13: null,
  workId: null,
  priority,
  notes: '',
  status: 'open',
  acquiredCopyId: null,
  coverAssetId: null,
  createdAt,
  updatedAt: createdAt,
});
const WISHES = [
  wish('1', 'Zama', 'low', '2026-01-03T00:00:00.000Z'),
  wish('2', 'Ábaco', 'high', '2026-01-01T00:00:00.000Z'),
  wish('3', 'Dune', 'normal', '2026-01-04T00:00:00.000Z'),
  wish('4', 'Babel', 'high', '2026-01-02T00:00:00.000Z'),
];
const titles = (ws: WishDTO[]) => ws.map((w) => w.title);

describe('wish order', () => {
  it('reads it from the URL, with priority as the default', () => {
    expect(wishSortOf(new URLSearchParams(''))).toBe('priority');
    expect(wishSortOf(new URLSearchParams('?sort=title'))).toBe('title');
    expect(wishSortOf(new URLSearchParams('?sort=nope'))).toBe('priority');
  });

  it('orders by priority (newest first within one), by date added and by title ignoring accents', () => {
    expect(titles(arrangeWishes(WISHES, 'priority'))).toEqual(['Babel', 'Ábaco', 'Dune', 'Zama']);
    expect(titles(arrangeWishes(WISHES, 'added'))).toEqual(['Dune', 'Zama', 'Babel', 'Ábaco']);
    expect(titles(arrangeWishes(WISHES, 'title'))).toEqual(['Ábaco', 'Babel', 'Dune', 'Zama']);
  });
});

describe('Wishlist', () => {
  let items: WishDTO[];
  beforeEach(() => {
    items = WISHES;
    history.replaceState(null, '', '/wishlist');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/wishlist')
          ? new Response(JSON.stringify({ items }), { status: 200 })
          : new Response('{}', { status: 404 }),
      ),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const onBought = vi.fn();
  const render = () =>
    renderUi(
      <main>
        <Wishlist onBought={onBought} />
      </main>,
    );
  const wishesIn = (el: HTMLElement) =>
    within(el)
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent);

  it('shows them in groups by priority, or in one list with another order', async () => {
    render();
    const next = await screen.findByRole('region', { name: 'The next ones' });
    expect(wishesIn(next)).toEqual(['Babel', 'Ábaco']);
    expect(wishesIn(screen.getByRole('region', { name: 'When I can' }))).toEqual(['Dune']);
    expect(wishesIn(screen.getByRole('region', { name: 'No hurry' }))).toEqual(['Zama']);
    expect(screen.getByText('4 books you want')).toBeTruthy();
    expect(await axeViolations(document.body)).toEqual([]);

    await userEvent.click(screen.getByRole('button', { name: 'Sort: Priority' }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Title' }));
    expect(location.search).toBe('?sort=title');
    expect(screen.queryByRole('region', { name: 'The next ones' })).toBeNull();
    expect(wishesIn(document.body)).toEqual(['Ábaco', 'Babel', 'Dune', 'Zama']);
  });

  it('buys a wish from its card and opens it by its title', async () => {
    render();
    const next = await screen.findByRole('region', { name: 'The next ones' });
    await userEvent.click(within(next).getAllByRole('button', { name: 'I bought it' })[0]!);
    expect(onBought).toHaveBeenCalledWith(expect.objectContaining({ title: 'Babel' }));
    await userEvent.click(within(next).getByRole('button', { name: 'Babel' }));
    expect(location.search).toBe('?wish=4');
    expect(await screen.findByRole('dialog', { name: 'Babel' })).toBeTruthy();
  });

  it('offers to add the first one when there are none', async () => {
    items = [];
    render();
    expect(await screen.findByRole('heading', { name: 'No wishes' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Add wish' })).toHaveLength(1);
  });
});
