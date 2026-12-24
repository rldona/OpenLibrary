import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CoverCandidate } from '@openlibrary/contracts/client';
import { BookForm } from '../src/pages/BookForm';
import { Covers } from '../src/pages/Covers';
import { axeViolations, renderUi } from './render';

const ISBN = '9788408079545';
const OLD = 'a'.repeat(64);
const NEW = 'b'.repeat(64);

const candidate = (n: number, over: Partial<CoverCandidate> = {}): CoverCandidate => ({
  url: `https://covers.openlibrary.org/b/id/${n}-L.jpg`,
  previewUrl: `https://covers.openlibrary.org/b/id/${n}-M.jpg`,
  source: 'Open Library',
  title: 'La sombra del viento',
  publisher: 'Booket',
  publishedYear: 2006,
  language: 'es',
  isbn13: null,
  ebook: false,
  ...over,
});
const FOUND = [
  candidate(1, { isbn13: ISBN, publisher: 'Planeta', publishedYear: 2008 }),
  candidate(2),
  candidate(3, { source: 'Apple Books', publisher: null, publishedYear: 2010, ebook: true }),
];

const item = (coverAssetId: string | null) => ({
  editionId: 'e1',
  workId: 'w1',
  title: 'La sombra del viento',
  authors: ['Carlos Ruiz Zafón'],
  isbn13: ISBN,
  language: 'es',
  coverAssetId,
});

type Call = { method: string; path: string; params: URLSearchParams; body?: Record<string, unknown> };
/** A server with one book, whose cover and version change with each PATCH. */
function serve(opts: { cover?: string | null; errors?: string[]; downloadFails?: boolean } = {}) {
  const calls: Call[] = [];
  let cover = opts.cover ?? null;
  let version = 3;
  const detail = () => ({
    work: { id: 'w1', title: 'La sombra del viento', authors: ['Carlos Ruiz Zafón'], version: 1 },
    editions: [{ id: 'e1', version, coverAssetId: cover, copies: [] }],
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const call: Call = {
        method: init.method ?? 'GET',
        path: url.pathname.replace('/api/v1', ''),
        params: url.searchParams,
        body: init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined,
      };
      calls.push(call);
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
      if (call.path === '/library') {
        const filter = call.params.get('cover');
        const items = filter === 'none' && cover ? [] : filter === 'small' ? [] : [item(cover)];
        return json({ items, total: items.length, tookMs: 1 });
      }
      if (call.path === '/lookup/covers')
        return json({ candidates: FOUND, sources: ['Open Library'], errors: opts.errors ?? [] });
      if (call.path === '/assets/fetch')
        return opts.downloadFails
          ? json({ detail: 'The provider answered with an error.' }, 502)
          : json({ id: NEW, mime: 'image/jpeg', width: 800, height: 1200, bytes: 1 }, 201);
      if (call.path === '/editions/e1' && call.method === 'PATCH') {
        const fields = call.body!.fields as { coverAssetId?: string | null };
        if (fields.coverAssetId !== undefined) cover = fields.coverAssetId;
        version++;
        return json(detail());
      }
      if (call.path === '/works/w1') return json(detail());
      return json({ items: [], subjects: [], languages: [] });
    }),
  );
  return calls;
}
const patches = (calls: Call[]) => calls.filter((c) => c.method === 'PATCH').map((c) => c.body);

/** jsdom does not load images: tells one it has arrived with these pixels. */
function arrive(img: Element, w: number, h: number) {
  Object.defineProperty(img, 'naturalWidth', { value: w, configurable: true });
  Object.defineProperty(img, 'naturalHeight', { value: h, configurable: true });
  fireEvent.load(img);
}
const large = (n: number) => document.querySelector(`img[src$="/${n}-L.jpg"]`)!;
const useButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Use this cover' });

async function openBook() {
  const user = userEvent.setup();
  renderUi(
    <main>
      <Covers />
    </main>,
  );
  await user.click(await screen.findByRole('button', { name: /La sombra del viento/ }));
  const dialog = await screen.findByRole('dialog', { name: 'Change cover' });
  await within(dialog).findByRole('heading', { name: 'Your edition (same ISBN)' });
  return { user, dialog };
}

afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, '', '/');
});

describe('Covers page', () => {
  it('starts with the books without a cover and searches with all the book’s data', async () => {
    const calls = serve();
    const { dialog } = await openBook();
    expect(screen.getByRole('button', { name: /Without a cover 1/, hidden: true })).toBeTruthy();
    const asked = calls.find((c) => c.path === '/lookup/covers')!.params;
    expect(Object.fromEntries(asked)).toEqual({
      title: 'La sombra del viento',
      author: 'Carlos Ruiz Zafón',
      isbn: ISBN,
      language: 'es',
    });
    // The same ISBN apart, and what each one is.
    const lists = within(dialog).getAllByRole('list');
    expect(within(lists[0]!).getAllByRole('button')).toHaveLength(1);
    expect(within(lists[1]!).getAllByRole('button')).toHaveLength(2);
    expect(within(dialog).getByRole('button', { name: /2010 · Ebook · Apple Books/ })).toBeTruthy();
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('changes nothing until it is confirmed, and Undo puts the old cover back', async () => {
    const calls = serve({ cover: OLD });
    history.replaceState(null, '', '/covers?show=all');
    const { user, dialog } = await openBook();
    expect(useButton().disabled).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: /Booket, 2006/ }));
    expect(useButton().disabled).toBe(true); // still downloading
    arrive(large(2), 328, 500);
    expect(within(dialog).getByText('328 × 500')).toBeTruthy();
    expect(patches(calls)).toEqual([]);

    await user.click(useButton());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((c) => c.path === '/assets/fetch')!.body).toEqual({ url: FOUND[1]!.url });
    expect(patches(calls)).toEqual([{ baseVersion: 3, fields: { coverAssetId: NEW } }]);

    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(patches(calls)).toHaveLength(2));
    expect(patches(calls)[1]).toEqual({ baseVersion: 4, fields: { coverAssetId: OLD } });
  });

  it('warns about a small picture, drops those that do not load and stays open if saving fails', async () => {
    const calls = serve({ downloadFails: true, errors: ['Apple Books: HTTP 503'] });
    const { user, dialog } = await openBook();
    expect(within(dialog).getByText(/Some searches failed \(Apple Books\)/)).toBeTruthy();
    const preview = dialog.querySelector('.cover-choice img[src$="/3-M.jpg"]')!;
    fireEvent.error(preview);
    expect(within(dialog).queryByRole('button', { name: /Ebook/ })).toBeNull();

    await user.click(within(dialog).getByRole('button', { name: /Planeta, 2008/ }));
    arrive(large(1), 128, 199);
    expect(within(dialog).getByText('It is a small picture and may look blurry.')).toBeTruthy();
    await user.click(useButton());
    expect(await screen.findByText('The provider answered with an error.')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Change cover' })).toBeTruthy();
    expect(useButton().disabled).toBe(false);
    expect(patches(calls)).toEqual([]);
  });

  it('a picture that cannot be downloaded cannot be used', async () => {
    serve();
    const { user, dialog } = await openBook();
    await user.click(within(dialog).getByRole('button', { name: /Booket, 2006/ }));
    fireEvent.error(large(2));
    expect(within(dialog).getByText(/could not be downloaded/)).toBeTruthy();
    expect(useButton().disabled).toBe(true);
  });

  it('searches what is typed, and the book again when the box is emptied', async () => {
    const calls = serve();
    const { user, dialog } = await openBook();
    const box = within(dialog).getByRole<HTMLInputElement>('searchbox');
    expect(box.value).toBe('La sombra del viento Carlos Ruiz Zafón');
    await user.clear(box);
    await user.type(box, 'zafon planeta{Enter}');
    const asked = () => calls.filter((c) => c.path === '/lookup/covers').map((c) => c.params.get('q'));
    await waitFor(() => expect(asked()).toEqual([null, 'zafon planeta']));
    await within(dialog).findByRole('heading', { name: 'Your edition (same ISBN)' });
    await user.clear(box);
    await user.type(box, '{Enter}');
    expect(box.value).toBe('La sombra del viento Carlos Ruiz Zafón');
  });

  it('says when no book is left and offers the rest', async () => {
    serve({ cover: OLD });
    const user = userEvent.setup();
    renderUi(<Covers />);
    expect(await screen.findByText('Every book has a cover')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Show all books' }));
    expect(await screen.findByRole('button', { name: /La sombra del viento/ })).toBeTruthy();
    expect(location.search).toBe('?show=all');
  });
});

describe('Looking for a cover from the book form', () => {
  const edit = () => ({
    kind: 'edit' as const,
    work: {
      id: 'w1',
      version: 1,
      title: 'La sombra del viento',
      subtitle: null,
      authors: ['Carlos Ruiz Zafón'],
      subjects: [],
      description: null,
      series: null,
    } as never,
    edition: {
      id: 'e1',
      version: 3,
      isbn13: ISBN,
      publisher: null,
      publishedYear: null,
      language: 'es',
      pages: null,
      format: null,
      coverAssetId: OLD,
      metadataSource: 'Manual',
      metadataStatus: 'complete',
    } as never,
  });

  async function pick(calls: Call[]) {
    const user = userEvent.setup();
    renderUi(<BookForm mode={edit()} onClose={vi.fn()} onAddCopy={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Search online…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change cover' });
    await user.click(await within(dialog).findByRole('button', { name: /Booket, 2006/ }));
    arrive(large(2), 328, 500);
    await user.click(useButton());
    // Only a preview: nothing is stored until the form is saved.
    expect(screen.queryByRole('dialog', { name: 'Change cover' })).toBeNull();
    expect(calls.some((c) => c.path === '/assets/fetch')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
  }

  it('saves the cover with the form', async () => {
    const calls = serve({ cover: OLD });
    await pick(calls);
    await waitFor(() => expect(patches(calls)).toEqual([{ baseVersion: 3, fields: { coverAssetId: NEW } }]));
  });

  it('keeps the cover the book had when the new one cannot be downloaded', async () => {
    const calls = serve({ cover: OLD, downloadFails: true });
    await pick(calls);
    expect(await screen.findByText(/the book keeps the one it had/)).toBeTruthy();
    expect(patches(calls)).toEqual([]);
  });
});
