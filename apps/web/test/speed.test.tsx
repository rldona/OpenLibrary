/** What makes the app answer at once: nothing here changes what it shows in the end. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LibraryItem, LibraryPage, WorkDetail } from '@openlibrary/contracts/client';
import { api, ApiError } from '../src/api';
import { App } from '../src/App';
import { lazyPage } from '../src/lib/lazy';
import { PAGING } from '../src/lib/queries';
import { renderUi } from './render';

const item = (n: number): LibraryItem => ({
  ...{ editionId: `e${n}`, workId: `w${n}`, title: `Book ${n}`, subtitle: null, authors: ['Ana Ruiz'] },
  ...{ subjects: [], publisher: null, publishedYear: null, language: 'es', isbn13: null, pages: 300 },
  ...{ coverAssetId: null, metadataStatus: 'complete', editionCount: 1, lastAcquiredOn: null },
  ...{ readingStatus: 'pending', favorite: false, rating: null },
  copies: [{ id: `c${n}`, code: `OL-${n}`, version: 1, locationId: 's1', locationPath: ['Shelf'] }],
});
const page = (items: LibraryItem[], total = items.length): LibraryPage => ({ items, total, tookMs: 1 });
const never = <T,>() => new Promise<T>(() => undefined);

beforeEach(() => {
  localStorage.setItem('ol.lang', 'en');
  localStorage.setItem('ol.signed-in', '1');
  history.replaceState(null, '', '/');
  vi.stubGlobal('scrollTo', vi.fn());
  vi.spyOn(api, 'me').mockImplementation(never);
  vi.spyOn(api, 'locations').mockResolvedValue({ items: [], unassigned: 0 });
  vi.spyOn(api, 'facets').mockResolvedValue({ subjects: [], languages: [] });
  vi.spyOn(api, 'library').mockImplementation(({ limit }) =>
    Promise.resolve(limit === 1 ? page([]) : page([item(1), item(2)])),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  localStorage.setItem('ol.lang', 'en');
});

const heart = async (n: number) =>
  (await screen.findAllByRole('button', { name: /(Add to|Remove from) favorites/ }))[n]!;

describe('starting', () => {
  it('shows the books without waiting for the session to be checked', async () => {
    renderUi(<App />);
    expect(await screen.findByRole('button', { name: 'Book 1' })).toBeTruthy();
  });

  it('goes to the sign-in screen when the session is gone', async () => {
    const gone = () => Promise.reject(new ApiError(401, {}));
    vi.spyOn(api, 'me').mockImplementation(gone);
    vi.spyOn(api, 'library').mockImplementation(gone);
    renderUi(<App />);
    expect(await screen.findByLabelText('Password')).toBeTruthy();
    expect(localStorage.getItem('ol.signed-in')).toBeNull();
  });
});

describe('signing out', () => {
  const signOut = async () => {
    history.replaceState(null, '', '/settings');
    renderUi(<App />);
    await userEvent.click((await screen.findAllByRole('button', { name: 'Sign out' }))[0]!);
  };

  it('does not say it is done when the server did not hear it', async () => {
    vi.spyOn(api, 'logout').mockRejectedValue(new TypeError('offline'));
    await signOut();
    expect((await screen.findAllByText('Cannot reach the server.')).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(localStorage.getItem('ol.signed-in')).toBe('1');
  });

  it('goes to the sign-in screen when it is, or when the session was already gone', async () => {
    vi.spyOn(api, 'logout').mockRejectedValue(new ApiError(401, {}));
    await signOut();
    expect(await screen.findByLabelText('Password')).toBeTruthy();
  });
});

describe('favorites', () => {
  it('marks the heart at once and asks for no list again', async () => {
    vi.spyOn(api, 'setFavorite').mockImplementation(never);
    renderUi(<App />);
    const button = await heart(1);
    const asked = vi.mocked(api.library).mock.calls.length;
    await userEvent.click(button);
    expect((await heart(1)).getAttribute('aria-pressed')).toBe('true');
    expect((await heart(0)).getAttribute('aria-pressed')).toBe('false');
    expect(vi.mocked(api.library).mock.calls.length).toBe(asked);
  });

  it('takes it back and says why when the server refuses', async () => {
    vi.spyOn(api, 'setFavorite').mockRejectedValue(new ApiError(500, { detail: 'No room for more love' }));
    renderUi(<App />);
    await userEvent.click(await heart(0));
    expect(await screen.findByText('No room for more love')).toBeTruthy();
    expect((await heart(0)).getAttribute('aria-pressed')).toBe('false');
  });
});

describe('opening a book', () => {
  it('starts asking for it before it is pressed, and shows what the list knows meanwhile', async () => {
    const work = vi.spyOn(api, 'work').mockImplementation(() => never<WorkDetail>());
    renderUi(<App />);
    const card = await screen.findByRole('button', { name: 'Book 2' });
    act(() => card.focus());
    await waitFor(() => expect(work).toHaveBeenCalledWith('w2'));
    await userEvent.click(card);
    expect(await screen.findByRole('heading', { level: 1, name: 'Book 2' })).toBeTruthy();
    expect(work).toHaveBeenCalledTimes(1);
  });
});

describe('long lists', () => {
  it('asks for larger pages as it goes on, up to the end', () => {
    const pages: LibraryPage[] = [];
    const asked = [PAGING.initialPageParam];
    for (;;) {
      const { limit, offset } = asked.at(-1)!;
      pages.push(
        page(
          Array.from({ length: Math.min(limit, 500 - offset) }, (_, i) => item(i)),
          500,
        ),
      );
      const next = PAGING.getNextPageParam(pages.at(-1)!, pages, asked.at(-1)!);
      if (!next) break;
      asked.push(next);
    }
    expect(asked).toEqual([
      { offset: 0, limit: 60 },
      { offset: 60, limit: 120 },
      { offset: 180, limit: 180 },
      { offset: 360, limit: 180 },
    ]);
  });

  it('brings the next page when the end comes near', async () => {
    let near: (() => void) | undefined;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: (e: { isIntersecting: boolean }[]) => void) {
          near = () => cb([{ isIntersecting: true }]);
        }
        observe() {}
        disconnect() {}
      },
    );
    vi.mocked(api.library).mockImplementation(({ limit, offset }) =>
      Promise.resolve(limit === 1 ? page([]) : page([item(offset ? 2 : 1)], 2)),
    );
    renderUi(<App />);
    await screen.findByRole('button', { name: 'Book 1' });
    await waitFor(() => expect(near).toBeTruthy());
    act(() => near!());
    expect(await screen.findByRole('button', { name: 'Book 2' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Load more/ })).toBeNull();
  });
});

describe('pages in files of their own', () => {
  it('offers to load again when the file is gone after a deploy', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let there = false;
    const Page = lazyPage(() =>
      there ? Promise.resolve(() => <p>Here</p>) : Promise.reject(new Error('404')),
    );
    const first = renderUi(<Page />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    first.unmount();
    // A failure is not kept: it is asked for again.
    there = true;
    renderUi(<Page />);
    expect(await screen.findByText('Here')).toBeTruthy();
  });
});
