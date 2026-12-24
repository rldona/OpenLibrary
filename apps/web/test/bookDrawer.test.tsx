import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { BookDrawer } from '../src/pages/BookDrawer';
import { axeViolations, renderUi } from './render';

const T = '2026-01-01T00:00:00.000Z';
const WORK = {
  ...{ id: 'w1', version: 1, createdAt: T, updatedAt: T, title: '1984', subtitle: null },
  ...{ authors: ['George Orwell'], subjects: [], description: null, series: null, seriesIndex: null },
  favorite: false,
};
const EDITION = {
  ...{ id: 'e1', version: 1, createdAt: T, updatedAt: T, workId: 'w1', isbn13: null, isbn10: null },
  ...{ publisher: null, publishedYear: null, language: null, pages: null, format: null },
  ...{ coverAssetId: null, metadataStatus: 'complete', metadataSource: null, copies: [] },
};

function serve(ebooks: object[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = new URL(input.replace('/api/v1', ''), 'http://x');
      const body =
        url.pathname === '/works/w1'
          ? { work: WORK, editions: [EDITION], readings: [], readingStatus: 'pending', quotes: [] }
          : url.pathname === '/ebooks' && url.searchParams.get('work') === 'w1'
            ? { items: ebooks, total: ebooks.length }
            : { items: [] };
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
}

const renderDrawer = () => {
  history.replaceState(null, '', '/?book=w1');
  const none = () => undefined;
  renderUi(<BookDrawer editBook={none} newEdition={none} addCopy={none} editCopy={none} retireCopy={none} />);
};

afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, '', '/');
});

describe('BookDrawer', () => {
  it('goes to the ebook of a book on paper', async () => {
    serve([{ id: 'b1', title: '1984', formats: [{ format: 'epub' }, { format: 'm4b' }] }]);
    renderDrawer();
    expect(await screen.findByRole('heading', { name: 'Also digital' })).toBeTruthy();
    expect(screen.getByText('EPUB · M4B')).toBeTruthy();
    expect(await axeViolations(screen.getByRole('dialog'))).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'See the ebook' }));
    expect(location.pathname + location.search).toBe('/ebooks?ebook=b1');
  });

  it('says nothing when there is no ebook', async () => {
    serve([]);
    renderDrawer();
    expect(await screen.findByRole('heading', { name: '1984' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Also digital' })).toBeNull();
  });
});
