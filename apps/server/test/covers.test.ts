import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { withCheckDigit, type CoverCandidate } from '@openlibrary/contracts';
import { makeApp, ORIGIN, webClient } from './helpers.js';
import { mainTitle } from '../src/lookup/covers.js';
import type { Fetch } from '../src/lookup/providers.js';

const OWN = withCheckDigit('978840807954');
const OTHER = withCheckDigit('978840805793');
const NO_COVER = withCheckDigit('978840816343');

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const APPLE_ART = 'https://is1-ssl.mzstatic.com/image/thumb/Publication/v4/x/9788408095590.jpg';

/** Trimmed answers of the real providers for "La sombra del viento". `down` makes a host fail. */
function providers(opts: { calls?: string[]; down?: string[] } = {}): Fetch {
  return (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    opts.calls?.push(url.toString());
    if (opts.down?.includes(url.hostname)) return new Response('no', { status: 503 });
    if (url.hostname === 'openlibrary.org' && url.pathname === '/api/books') {
      if (url.searchParams.get('bibkeys') !== `ISBN:${OWN}`) return json({});
      return json({
        [`ISBN:${OWN}`]: {
          title: 'La sombra del viento',
          authors: [{ name: 'Carlos Ruiz Zafón' }],
          publishers: [{ name: 'Planeta' }],
          publish_date: '2008',
          cover: { large: 'https://covers.openlibrary.org/b/id/11-L.jpg' },
        },
      });
    }
    if (url.pathname === '/search.json') {
      return json({
        docs: [
          {
            key: '/works/OL1W',
            title: 'La sombra del viento',
            author_name: ['Carlos Ruiz Zafón'],
            cover_i: 20,
            edition_count: 4,
          },
          {
            key: '/works/OL2W',
            title: 'Marina',
            author_name: ['Carlos Ruiz Zafón'],
            cover_i: 21,
            edition_count: 1,
          },
        ],
      });
    }
    if (url.pathname === '/works/OL1W/editions.json') {
      return json({
        entries: [
          {
            title: 'The shadow of the wind',
            languages: [{ key: '/languages/eng' }],
            covers: [30],
          },
          {
            title: 'La sombra del viento',
            languages: [{ key: '/languages/spa' }],
            publishers: ['Booket'],
            publish_date: 'March 2006',
            isbn_13: [OTHER],
            covers: [-1, 31],
          },
          {
            title: 'La sombra del viento',
            languages: [{ key: '/languages/spa' }],
            isbn_13: [NO_COVER],
          },
        ],
      });
    }
    if (url.hostname === 'books.google.com') {
      const info = {
        [`ISBN:${OWN}`]: {
          thumbnail_url: 'https://books.google.com/books/content?id=OWNVOL&printsec=frontcover&img=1&zoom=5',
        },
        [`ISBN:${NO_COVER}`]: { info_url: 'https://books.google.com/books?id=none' },
      };
      return new Response(`var _GBSBookInfo = ${JSON.stringify(info)};`);
    }
    if (url.hostname === 'www.googleapis.com') {
      return json({
        items: [
          {
            volumeInfo: {
              title: 'La sombra del viento',
              authors: ['Ruiz Zafón, Carlos'],
              language: 'es',
              imageLinks: { thumbnail: 'http://books.google.com/books/content?id=TEXTVOL&zoom=1&edge=curl' },
            },
          },
          { volumeInfo: { title: 'La sombra del viento', authors: ['Carlos Ruiz Zafón'] } }, // no picture
        ],
      });
    }
    if (url.hostname === 'itunes.apple.com') {
      const art = { artworkUrl100: `${APPLE_ART}/100x100bb.jpg`, releaseDate: '2010-05-27T07:00:00Z' };
      return json({
        results: [
          { trackName: 'La Sombra del Viento', artistName: 'Carlos Ruiz Zafón', ...art },
          {
            trackName: 'La sombra del viento (Guía de lectura)',
            artistName: 'ResumenExpress',
            artworkUrl100: 'https://is1-ssl.mzstatic.com/image/guide.jpg/100x100bb.jpg',
          },
          {
            trackName: 'El Juego del Ángel',
            artistName: 'Carlos Ruiz Zafón',
            artworkUrl100: 'https://is1-ssl.mzstatic.com/image/angel.jpg/100x100bb.jpg',
          },
        ],
      });
    }
    return new Response('no', { status: 404 });
  }) as Fetch;
}

const book = `title=La%20sombra%20del%20viento&author=Carlos%20Ruiz%20Zaf%C3%B3n&language=es`;
const urls = (candidates: CoverCandidate[]) => candidates.map((c) => c.url);

describe('cover search', () => {
  it('offers the same ISBN first, then the same title, then the editions in other languages', async () => {
    const calls: string[] = [];
    const { app } = await makeApp({ fetch: providers({ calls }) });
    const c = await webClient(app);
    const r = await c.get(`/lookup/covers?${book}&isbn=${OWN}`);
    expect(r.status).toBe(200);
    expect(r.body.errors).toEqual([]);
    expect([...r.body.sources].sort()).toEqual(['Apple Books', 'Google Books', 'Open Library']);

    const found = r.body.candidates as CoverCandidate[];
    expect(found.slice(0, 3).map((x) => x.isbn13 === OWN)).toEqual([true, true, false]);
    // Google is asked for the large picture, and the preview is of that same picture.
    expect(found[0]).toMatchObject({
      url: 'https://books.google.com/books/content?id=OWNVOL&printsec=frontcover&img=1&zoom=1&fife=w800-h1200',
      previewUrl:
        'https://books.google.com/books/content?id=OWNVOL&printsec=frontcover&img=1&zoom=1&fife=w240-h360',
      source: 'Google Books',
      publisher: 'Planeta',
      publishedYear: 2008,
    });
    expect(found.find((x) => x.isbn13 === OTHER)).toMatchObject({
      url: 'https://covers.openlibrary.org/b/id/31-L.jpg',
      previewUrl: 'https://covers.openlibrary.org/b/id/31-M.jpg',
      publisher: 'Booket',
      publishedYear: 2006,
      language: 'es',
    });
    expect(found.find((x) => x.ebook)).toMatchObject({
      url: `${APPLE_ART}/1200x1200bb.jpg`,
      previewUrl: `${APPLE_ART}/400x400bb.jpg`,
      source: 'Apple Books',
    });
    expect(found.at(-1)!.title).toBe('The shadow of the wind');

    // Neither other books by the author nor a study guide by someone else.
    expect(urls(found).join()).not.toMatch(/angel|guide|\/21-L/);
    // The ISBNs of the other editions in that language are asked to Google in one request.
    const google = calls.filter((u) => new URL(u).hostname === 'books.google.com');
    expect(google).toHaveLength(1);
    expect(new URL(google[0]!).searchParams.get('bibkeys')).toBe(
      [OWN, OTHER, NO_COVER].map((i) => `ISBN:${i}`).join(','),
    );
  });

  it('does not let the many editions of Open Library bury Apple Books, and asks the Spanish store too', async () => {
    const stores: string[] = [];
    const { app } = await makeApp({
      fetch: (async (input: string | URL | Request) => {
        const url = new URL(String(input));
        if (url.pathname === '/search.json')
          return json({
            docs: [{ key: '/works/OL4W', title: 'Dune', author_name: ['Frank Herbert'], edition_count: 90 }],
          });
        if (url.pathname === '/works/OL4W/editions.json')
          return json({
            entries: Array.from({ length: 90 }, (_, i) => ({ title: 'Dune', covers: [100 + i] })),
          });
        if (url.hostname === 'itunes.apple.com') {
          const store = url.searchParams.get('country')!;
          stores.push(store);
          if (store === 'us') return json({}, 403);
          const art = (id: string) => `https://is1-ssl.mzstatic.com/image/${id}.jpg/100x100bb.jpg`;
          return json({
            results: [
              { trackName: 'Dune Messiah', artistName: 'Frank Herbert', artworkUrl100: art('messiah') },
              {
                trackName: 'Dune (Las crónicas de Dune 1)',
                artistName: 'Frank Herbert',
                artworkUrl100: art('dune'),
              },
            ],
          });
        }
        return json({});
      }) as Fetch,
    });
    const r = await (
      await webClient(app)
    ).get('/lookup/covers?title=Dune&author=Frank%20Herbert&language=en');
    const found = r.body.candidates as CoverCandidate[];
    expect(stores.sort()).toEqual(['es', 'us']);
    // One store that answers is enough.
    expect(r.body.errors).toEqual([]);
    expect(found).toHaveLength(60);
    expect(found.slice(0, 2).map((x) => x.source)).toContain('Apple Books');
    expect(found.findIndex((x) => x.url.includes('/dune.jpg/'))).toBeLessThan(2);
  });

  it('trusts the search when the author is written in another script', async () => {
    const { app } = await makeApp({
      fetch: (async (input: string | URL | Request) => {
        const url = new URL(String(input));
        if (url.pathname === '/search.json')
          return json({
            docs: [
              { key: '/works/OL3W', title: '海辺のカフカ', author_name: ['村上春樹'], edition_count: 61 },
            ],
          });
        if (url.pathname === '/works/OL3W/editions.json')
          return json({ entries: [{ title: 'Kafka en la orilla', covers: [40] }] });
        return url.hostname === 'www.googleapis.com' ? json({}, 429) : json({ results: [] });
      }) as Fetch,
    });
    const r = await (
      await webClient(app)
    ).get('/lookup/covers?title=Kafka%20en%20la%20orilla&author=Haruki%20Murakami&language=es');
    expect(urls(r.body.candidates)).toEqual(['https://covers.openlibrary.org/b/id/40-L.jpg']);
    // Google answered about the ISBNs but not the search by title: covers may be missing, so it is said.
    expect(r.body.errors).toEqual(['Google Books: HTTP 429']);
  });

  it('remembers a complete answer for a while, but not one with a provider missing', async () => {
    const calls: string[] = [];
    const ok = await makeApp({ fetch: providers({ calls }) });
    const c = await webClient(ok.app);
    await c.get(`/lookup/covers?${book}`);
    const n = calls.length;
    await c.get(`/lookup/covers?${book}`);
    expect(calls).toHaveLength(n);
    ok.advance(16 * 60_000);
    await c.get(`/lookup/covers?${book}`);
    expect(calls.length).toBeGreaterThan(n);

    const partialCalls: string[] = [];
    const partial = await makeApp({
      fetch: providers({ calls: partialCalls, down: ['itunes.apple.com'] }),
    });
    const p = await webClient(partial.app);
    const r = await p.get(`/lookup/covers?${book}`);
    expect(r.status).toBe(200);
    expect(r.body.candidates.length).toBeGreaterThan(0);
    expect(r.body.errors).toEqual(['Apple Books: HTTP 503']);
    const before = partialCalls.length;
    await p.get(`/lookup/covers?${book}`);
    expect(partialCalls.length).toBeGreaterThan(before);
  });

  it('offline it answers with no covers and every provider in the errors', async () => {
    const { app } = await makeApp();
    const c = await webClient(app);
    const r = await c.get(`/lookup/covers?${book}&isbn=${OWN}`);
    expect(r.status).toBe(200);
    expect(r.body.candidates).toEqual([]);
    expect(r.body.errors).toHaveLength(3);
  });

  it('searches what is typed: words without filtering by title, or an ISBN', async () => {
    const { app } = await makeApp({ fetch: providers() });
    const c = await webClient(app);
    const words = await c.get('/lookup/covers?q=zafon');
    expect(urls(words.body.candidates)).toContain('https://covers.openlibrary.org/b/id/21-L.jpg');
    expect(urls(words.body.candidates).join()).toMatch(/angel/);

    // What is typed wins over the book's data, and an ISBN also brings its other editions.
    const isbn = await c.get(`/lookup/covers?title=Otro&q=${OWN.slice(0, 3)}-${OWN.slice(3)}`);
    expect(isbn.body.candidates[0]).toMatchObject({ isbn13: OWN });
    expect(urls(isbn.body.candidates)).toContain('https://covers.openlibrary.org/b/id/31-L.jpg');
  });

  it('rejects an empty search, a wrong ISBN and a repeated parameter; needs a session', async () => {
    const { app } = await makeApp();
    const c = await webClient(app);
    const empty = await c.get('/lookup/covers?title=%20');
    expect(empty.status).toBe(400);
    expect(empty.body.detail).toBe('Type a title, an author or an ISBN to look for covers.');
    expect((await c.get('/lookup/covers?isbn=9788408079540')).status).toBe(400);
    expect((await c.get('/lookup/covers?q=a&q=b')).status).toBe(400);
    expect((await app.inject({ url: '/api/v1/lookup/covers?q=a' })).statusCode).toBe(401);
  });

  it('cuts the title where catalogs stop agreeing', () => {
    expect(mainTitle('Sapiens. De animales a dioses')).toBe('Sapiens');
    expect(mainTitle('Patria: una novela')).toBe('Patria');
    expect(mainTitle('El Aleph (edición conmemorativa)')).toBe('El Aleph');
    expect(mainTitle('Dr. Jekyll y Mr. Hyde')).toBe('Dr. Jekyll y Mr. Hyde');
    expect(mainTitle('Spider-Man')).toBe('Spider-Man');
  });
});

describe('storing a cover from a provider', () => {
  /** A picture with a dark half, so that two sizes of it match and its mirror image does not. */
  const picture = (width: number, height: number, side: 'left' | 'right') =>
    sharp({ create: { width, height, channels: 3, background: '#f0e0c0' } })
      .composite([
        {
          input: { create: { width: width / 2, height, channels: 3, background: '#203050' } },
          left: side === 'left' ? 0 : width / 2,
          top: 0,
        },
      ])
      .jpeg()
      .toBuffer();
  const THUMB = 'https://books.google.com/books/content?id=V&printsec=frontcover&img=1&zoom=1&source=gbs_api';

  async function store(url: string, large: Buffer | null) {
    const thumb = await picture(128, 192, 'left');
    const { app } = await makeApp({
      fetch: (async (input: string | URL | Request) => {
        const u = new URL(String(input));
        if (u.searchParams.has('fife'))
          return new Response(large && new Uint8Array(large), { status: large ? 200 : 500 });
        return new Response(new Uint8Array(thumb));
      }) as Fetch,
    });
    return (await webClient(app)).post('/assets/fetch', { url });
  }

  it('keeps the large version of a Google Books thumbnail when it is the same picture', async () => {
    const r = await store(THUMB, await picture(800, 1200, 'left'));
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ width: 800, height: 1200 });
  });

  it('keeps the thumbnail when the large version is another picture or is not there', async () => {
    expect((await store(THUMB, await picture(800, 1200, 'right'))).body).toMatchObject({ width: 128 });
    expect((await store(THUMB, null)).body).toMatchObject({ width: 128 });
  });

  it('accepts Apple Books covers and still refuses any other host', async () => {
    expect((await store(`${APPLE_ART}/1200x1200bb.jpg`, null)).status).toBe(201);
    expect((await store('https://mzstatic.com.evil.test/a.jpg', null)).status).toBe(400);
    expect((await store('https://evil-ssl.mzstatic.com/a.jpg', null)).status).toBe(400);
  });

  it('lets the web show the covers of the three providers', async () => {
    const { app } = await makeApp();
    const csp = (await app.inject({ url: '/api/v1/health' })).headers['content-security-policy'] as string;
    const img = csp.split(';').find((d) => d.trim().startsWith('img-src'))!;
    for (const host of ['covers.openlibrary.org', 'books.google.com', '*.mzstatic.com'])
      expect(img).toContain(`https://${host}`);
  });
});

describe('library filter by cover', () => {
  it('finds the books without a cover and those with a small one', async () => {
    const { app } = await makeApp();
    const c = await webClient(app);
    const upload = async (width: number) => {
      const r = await app.inject({
        method: 'POST',
        url: '/api/v1/assets',
        headers: { origin: ORIGIN, 'content-type': 'image/png' },
        cookies: { ol_session: c.token },
        payload: await sharp({ create: { width, height: width * 1.5, channels: 3, background: '#8a3b12' } })
          .png()
          .toBuffer(),
      });
      return r.json().id as string;
    };
    const add = (title: string, coverAssetId?: string) =>
      c.post('/books', { work: { title }, edition: { coverAssetId }, copy: {} });
    await add('Bare');
    await add('Tiny', await upload(128));
    await add('Sharp', await upload(600));

    const titles = async (qs: string) =>
      (await c.get(`/library${qs}`)).body.items.map((i: { title: string }) => i.title);
    expect(await titles('?cover=none')).toEqual(['Bare']);
    expect(await titles('?cover=small')).toEqual(['Tiny']);
    expect(await titles('')).toEqual(['Bare', 'Sharp', 'Tiny']);
    expect((await c.get('/library?cover=small')).body.total).toBe(1);
    expect((await c.get('/library?cover=huge')).status).toBe(400);
  });
});
