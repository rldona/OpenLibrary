import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { EbookDTO, EbookSource } from '@openlibrary/contracts/client';
import { Ebooks } from '../src/pages/Ebooks';
import { fmtAgo, fmtBytes } from '../src/lib/format';
import { axeViolations, renderUi, setWidth } from './render';

const EMAIL = 'ebooks@project.iam.gserviceaccount.com';
const base: EbookSource = {
  available: true,
  email: EMAIL,
  folder: { name: 'Libros', link: 'https://drive.google.com/drive/folders/abc' },
  scanning: false,
  settling: false,
  lastScanAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  stale: false,
  lastError: null,
  total: 2,
  pendingRemoval: null,
};
const book = (id: string, title: string, format: string, kind: 'ebook' | 'audiobook'): EbookDTO => ({
  id,
  title,
  authors: ['George Orwell'],
  formats: [{ format, kind, size: 1_500_000, files: 1, link: `https://drive.google.com/file/d/${id}/view` }],
  folderPath: 'Novelas',
  addedAt: '2026-01-01T00:00:00.000Z',
});
const BOOKS = [book('1', '1984', 'epub', 'ebook'), book('2', 'Rebelión', 'm4b', 'audiobook')];

/** Fake server; `after` is the folder's status once something is asked to change. */
function serve(source: Partial<EbookSource>, after: Partial<EbookSource> = {}) {
  const calls: string[] = [];
  let now = { ...base, ...source };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      const url = new URL(input.replace('/api/v1', ''), 'http://x');
      calls.push(`${method} ${url.pathname}${url.search}${init.body ? ` ${String(init.body)}` : ''}`);
      let body: unknown;
      if (url.pathname === '/ebooks/source/folders') body = { items: [{ id: 'abc', name: 'Libros' }] };
      else if (url.pathname.startsWith('/ebooks/source')) {
        if (method !== 'GET') now = { ...now, ...after };
        body = now;
      } else if (url.pathname === '/ebooks/facets')
        body = {
          kinds: [
            { kind: 'ebook', count: 1 },
            { kind: 'audiobook', count: 1 },
          ],
          authors: [{ name: 'George Orwell', count: 2 }],
        };
      else if (url.pathname === '/ebooks') {
        const kind = url.searchParams.get('kind');
        const items = BOOKS.filter((b) => !kind || b.formats[0]!.kind === kind);
        body = { items, total: items.length };
      } else body = BOOKS.find((b) => url.pathname.endsWith(`/${b.id}`));
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  return calls;
}

const renderPage = () =>
  renderUi(
    <main>
      <Ebooks />
    </main>,
  );

const realMatchMedia = window.matchMedia;
beforeEach(() => {
  setWidth(1280);
  history.replaceState(null, '', '/ebooks');
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.matchMedia = realMatchMedia;
  history.replaceState(null, '', '/');
});

describe('Ebooks', () => {
  it('lists the books, filters by kind and opens one in Drive', async () => {
    const calls = serve({});
    renderPage();
    expect(await screen.findByText('2 books · updated 5 minutes ago')).toBeTruthy();
    expect(await screen.findByRole('button', { name: /1984/ })).toBeTruthy();
    expect(calls.some((c) => c.startsWith('POST'))).toBe(false);
    expect(await axeViolations(screen.getByRole('main'))).toEqual([]);

    fireEvent.click(await screen.findByRole('button', { name: 'Audiobooks 1' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /1984/ })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: /Rebelión/ }));
    const panel = await screen.findByRole('dialog', { name: 'Rebelión' });
    const link = within(panel).getByRole('link', { name: /Open in Drive/ });
    expect(link.getAttribute('href')).toBe('https://drive.google.com/file/d/2/view');
    expect(within(panel).getByText('Audiobook · 1.5 MB')).toBeTruthy();
    expect(await axeViolations(panel)).toEqual([]);
    fireEvent.click(within(panel).getByRole('button', { name: 'George Orwell' }));
    expect(location.search).toContain('author=George+Orwell');
    expect(location.search).not.toContain('kind');
  });

  it('looks for changes on opening when the last look is old', async () => {
    const calls = serve({ stale: true }, { stale: false, scanning: true });
    renderPage();
    expect(await screen.findByText(/looking for changes in Drive/)).toBeTruthy();
    expect(calls.filter((c) => c === 'POST /ebooks/source/scan')).toHaveLength(1);
  });

  it('without a folder explains the steps and connects one', async () => {
    const calls = serve(
      { folder: null, total: 0, lastScanAt: null },
      { folder: base.folder, scanning: true, settling: true },
    );
    renderPage();
    expect(await screen.findByText(EMAIL)).toBeTruthy();
    expect(await axeViolations(screen.getByRole('main'))).toEqual([]);
    fireEvent.click(await screen.findByRole('button', { name: 'Libros' }));
    await waitFor(() => expect(calls).toContain('PUT /ebooks/source {"folder":"abc"}'));
    expect(await screen.findByRole('button', { name: 'Refreshing…' })).toBeTruthy();
  });

  it('without a key on the server says what is missing', async () => {
    serve({ available: false, email: null, folder: null, total: 0, lastScanAt: null });
    renderPage();
    expect(await screen.findByText(/GOOGLE_SERVICE_ACCOUNT_KEY/)).toBeTruthy();
  });

  it('keeps the list when Drive fails, and asks before a large removal', async () => {
    const calls = serve({ lastError: 'The folder cannot be read.', pendingRemoval: 12, total: 20 });
    renderPage();
    const text = await screen.findByText(/The list stays as it was/);
    expect(text.closest('[role=alert]')).toBeTruthy();
    expect(screen.getByText(/12 of the 20 books/)).toBeTruthy();
    expect(await screen.findByRole('button', { name: /1984/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep the list' }));
    await waitFor(() => expect(calls).toContain('POST /ebooks/source/confirm {"action":"keep"}'));
  });

  it('disconnecting asks what to do with the list', async () => {
    const calls = serve({}, { folder: null });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Folder' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(await axeViolations(dialog)).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep the list' }));
    await waitFor(() => expect(calls).toContain('DELETE /ebooks/source?list=keep'));
    expect(await screen.findByText(/no longer updated/)).toBeTruthy();
  });

  it('on phones, switches between paper and digital', async () => {
    setWidth(375);
    serve({});
    renderPage();
    const nav = await screen.findByRole('navigation', { name: 'Paper or digital' });
    expect(within(nav).getByRole('link', { name: 'Digital' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(within(nav).getByRole('link', { name: 'Paper' }));
    expect(location.pathname).toBe('/');
  });
});

it('formats sizes and how long ago', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  expect(fmtAgo('2026-01-01T11:59:40Z', now)).toBe('now');
  expect(fmtAgo('2026-01-01T09:00:00Z', now)).toBe('3 hours ago');
  expect(fmtAgo('2025-12-31T11:00:00Z', now)).toBe('yesterday');
  expect(fmtBytes(83_000)).toBe('83 kB');
  expect(fmtBytes(2_340_000_000)).toBe('2.3 GB');
});
