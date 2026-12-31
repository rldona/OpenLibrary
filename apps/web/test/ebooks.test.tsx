import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type {
  CoverCandidate,
  EbookDTO,
  EbookField,
  EbookPatch,
  EbookSource,
} from '@openlibrary/contracts/client';
import { EbookFolder } from '../src/pages/EbookFolder';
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
  unread: 0,
  total: 2,
  hidden: 0,
  pendingRemoval: null,
  openReader: null,
};
const book = (id: string, title: string, format: string, kind: 'ebook' | 'audiobook'): EbookDTO => ({
  id,
  title,
  authors: ['George Orwell'],
  ...{ subtitle: null, series: null, seriesIndex: null, language: 'es', publisher: 'RBA' },
  ...{ publishedYear: 2013, isbn13: '9788437604947', coverAssetId: null, ownerFields: [] },
  ...{ favorite: false, hidden: false, notes: '' },
  formats: [{ format, kind, size: 1_500_000, files: 1, link: `https://drive.google.com/file/d/${id}/view` }],
  folderPath: 'Novelas',
  addedAt: '2026-01-01T00:00:00.000Z',
  paper: null,
});
const BOOKS = [book('1', '1984', 'epub', 'ebook'), book('2', 'Rebelión', 'm4b', 'audiobook')];

const FOUND: CoverCandidate = {
  ...{
    title: 'Mil novecientos',
    publisher: 'Destino',
    publishedYear: 2010,
    isbn13: null,
    ebook: false,
    language: 'es',
  },
  ...{ url: 'https://covers.openlibrary.org/b/id/1-L.jpg', source: 'Open Library' },
  previewUrl: 'https://covers.openlibrary.org/b/id/1-M.jpg',
};

/** Fake server; `after` is the folder's status once something is asked to change. */
function serve(
  source: Partial<EbookSource>,
  after: Partial<EbookSource> = {},
  books = structuredClone(BOOKS),
) {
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
        body = { ...now, hidden: books.filter((b) => b.hidden).length };
      } else if (url.pathname === '/ebooks/facets')
        body = {
          kinds: [
            { kind: 'ebook', count: 1 },
            { kind: 'audiobook', count: 1 },
          ],
          authors: [{ name: 'George Orwell', count: 2 }],
          favorites: books.filter((b) => b.favorite).length,
          hidden: books.filter((b) => b.hidden).length,
        };
      else if (url.pathname === '/ebooks') {
        const kind = url.searchParams.get('kind');
        const on = (k: string) => url.searchParams.get(k) === 'true';
        const items = books.filter(
          (b) =>
            (!kind || b.formats[0]!.kind === kind) &&
            b.hidden === on('hidden') &&
            (!on('favorite') || b.favorite),
        );
        body = { items, total: items.length };
      } else if (url.pathname === '/lookup/covers') body = { candidates: [FOUND], errors: [] };
      else if (url.pathname === '/assets/fetch') body = { id: 'f'.repeat(64) };
      else {
        const found = books.find((b) => url.pathname.endsWith(`/${b.id}`))!;
        if (method === 'PATCH') {
          const { fields = {}, useFile = [] } = JSON.parse(String(init.body)) as EbookPatch;
          Object.assign(found, fields, {
            ownerFields: [...found.ownerFields, ...Object.keys(fields)].filter(
              (k) => !useFile.includes(k as EbookField),
            ),
          });
        }
        body = found;
      }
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

const renderFolder = () =>
  renderUi(
    <main>
      <EbookFolder />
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

  it('the folder is in Settings: disconnecting asks what to do with the list', async () => {
    const calls = serve({}, { folder: null });
    const page = renderPage();
    fireEvent.click(await screen.findByRole('link', { name: 'Folder' }));
    expect(location.pathname).toBe('/settings/ebooks');
    page.unmount();
    renderFolder();
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(await axeViolations(dialog)).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep the list' }));
    await waitFor(() => expect(calls).toContain('DELETE /ebooks/source?list=keep'));
    expect(await screen.findByText(/no longer updated/)).toBeTruthy();
    // And the steps to connect another one.
    expect(await screen.findByRole('button', { name: 'Libros' })).toBeTruthy();
  });

  it('says what is missing when the server lost its key, and keeps the folder', async () => {
    serve({ available: false, email: null });
    renderFolder();
    expect(await screen.findByText(/GOOGLE_SERVICE_ACCOUNT_KEY/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Change folder' })).toBeNull();
    expect(screen.queryByText(/Shared with/)).toBeNull();
  });

  it('changes the folder for another one', async () => {
    const calls = serve({});
    renderFolder();
    fireEvent.click(await screen.findByRole('button', { name: 'Change folder' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Libros' }));
    await waitFor(() => expect(calls).toContain('PUT /ebooks/source {"folder":"abc"}'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Libros' })).toBeNull());
  });

  it('explains how to bring the covers of OpenReader, and counts them once they come', async () => {
    serve({});
    const { unmount } = renderFolder();
    expect((await screen.findByText(/share its “OpenReader\/Común” folder/)).textContent).toContain(EMAIL);
    expect(await axeViolations(screen.getByRole('main'))).toEqual([]);
    unmount();
    serve({ openReader: { covers: 3, changedAt: null } });
    renderFolder();
    expect(await screen.findByText(/3 books show the cover/)).toBeTruthy();
  });

  it('says how many files are still to be read', async () => {
    serve({ unread: 7 });
    renderPage();
    expect(await screen.findByText(/reading data and covers \(7 files left\)/)).toBeTruthy();
  });

  it('corrects the data, sending only what changed, and goes back to the file', async () => {
    const calls = serve({});
    history.replaceState(null, '', '/ebooks?ebook=1');
    renderPage();
    const panel = await screen.findByRole('dialog', { name: '1984' });
    expect(within(panel).getByText('RBA')).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Edit details' }));
    const form = await screen.findByRole('dialog', { name: 'Edit details' });
    expect(await axeViolations(form)).toEqual([]);
    const type = (label: RegExp, value: string) =>
      fireEvent.change(within(form).getByLabelText(label), { target: { value } });
    const save = () => fireEvent.click(within(form).getByRole('button', { name: 'Save changes' }));

    type(/^ISBN/, '123');
    save();
    expect(await within(form).findByText(/Invalid ISBN/)).toBeTruthy();
    expect(calls.some((c) => c.startsWith('PATCH'))).toBe(false);
    type(/^ISBN/, '9788437604947');
    type(/^Title/, 'Mil novecientos ochenta y cuatro');
    type(/^Author/, 'George Orwell; Ana Gil');
    save();
    await waitFor(() =>
      expect(calls).toContain(
        'PATCH /ebooks/1 {"fields":{"title":"Mil novecientos ochenta y cuatro","authors":["George Orwell","Ana Gil"]}}',
      ),
    );

    const after = await screen.findByRole('dialog', { name: 'Mil novecientos ochenta y cuatro' });
    fireEvent.click(within(after).getByRole('button', { name: 'Edit details' }));
    expect(await screen.findByText('You corrected: Title, Author(s).')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: "Use the file's data" }));
    await waitFor(() => expect(calls).toContain('PATCH /ebooks/1 {"useFile":["title","authors"]}'));
  });

  it('marks favorites, from the cover and the panel, and lists them', async () => {
    const calls = serve({});
    renderPage();
    const hearts = await screen.findAllByRole('button', { name: 'Add to favorites' });
    expect(hearts).toHaveLength(2);
    fireEvent.click(hearts[0]!);
    await waitFor(() => expect(calls).toContain('PATCH /ebooks/1 {"fields":{"favorite":true}}'));
    fireEvent.click(await screen.findByRole('button', { name: 'Favorites 1' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Rebelión/ })).toBeNull());
    expect(await axeViolations(screen.getByRole('main'))).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: /1984/ }));
    const panel = await screen.findByRole('dialog', { name: '1984' });
    fireEvent.click(within(panel).getByRole('button', { name: 'Remove from favorites' }));
    await waitFor(() => expect(calls).toContain('PATCH /ebooks/1 {"fields":{"favorite":false}}'));
  });

  it('says which books are also on paper and goes to them', async () => {
    serve({}, {}, [{ ...BOOKS[0]!, paper: 'w1' }, BOOKS[1]!]);
    renderPage();
    const card = await screen.findByRole('button', { name: /1984/ });
    expect(within(card).getByText('Paper')).toBeTruthy();
    expect(within(screen.getByRole('button', { name: /Rebelión/ })).queryByText('Paper')).toBeNull();
    fireEvent.click(card);
    const panel = await screen.findByRole('dialog', { name: '1984' });
    expect(within(panel).getByText('Also on paper')).toBeTruthy();
    expect(await axeViolations(panel)).toEqual([]);
    fireEvent.click(within(panel).getByRole('button', { name: 'See the book' }));
    expect(location.pathname + location.search).toBe('/?book=w1');
  });

  it('keeps notes', async () => {
    const calls = serve({});
    history.replaceState(null, '', '/ebooks?ebook=1');
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit notes' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Notes' }), { target: { value: ' Prestado ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls).toContain('PATCH /ebooks/1 {"fields":{"notes":"Prestado"}}'));
    expect(await screen.findByText('Prestado')).toBeTruthy();
  });

  it('hides a book, undoes it, and shows the hidden ones', async () => {
    const calls = serve({});
    history.replaceState(null, '', '/ebooks?ebook=1');
    renderPage();
    const hide = async () =>
      fireEvent.click(await screen.findByRole('button', { name: 'Hide from the list' }));
    await hide();
    await waitFor(() => expect(screen.queryByRole('button', { name: /1984/ })).toBeNull());
    expect(location.search).toBe('');
    expect(await screen.findByText(/^1 book ·/)).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls).toContain('PATCH /ebooks/1 {"fields":{"hidden":false}}'));
    fireEvent.click(await screen.findByRole('button', { name: /1984/ }));
    await hide();
    fireEvent.click(await screen.findByRole('button', { name: 'Hidden 1' }));
    fireEvent.click(await screen.findByRole('button', { name: /1984/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Show in the list' }));
    await waitFor(() => expect(calls.filter((c) => c.endsWith('"hidden":false}}'))).toHaveLength(2));
  });

  it('changes the cover for one found online, and undoes it', async () => {
    const calls = serve({});
    history.replaceState(null, '', '/ebooks?ebook=1');
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Change cover' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change cover' });
    fireEvent.click(await within(dialog).findByRole('button', { name: /Mil novecientos/ }));
    const large = await waitFor(() => {
      const img = dialog.querySelector<HTMLImageElement>(`figure img[src="${FOUND.url}"]`);
      expect(img).toBeTruthy();
      return img!;
    });
    Object.defineProperties(large, { naturalWidth: { value: 400 }, naturalHeight: { value: 600 } });
    fireEvent.load(large);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Use this cover' }));
    await waitFor(() =>
      expect(calls).toContain(`PATCH /ebooks/1 {"fields":{"coverAssetId":"${'f'.repeat(64)}"}}`),
    );
    expect(await screen.findByRole('button', { name: "Use the file's cover" })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls).toContain('PATCH /ebooks/1 {"useFile":["coverAssetId"]}'));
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
