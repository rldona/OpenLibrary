import { generateKeyPairSync, verify } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  uuidv7,
  type EbookDTO,
  type EbookSource,
  type ImportReport,
  type SyncOpResult,
  type SyncPullPage,
  type SyncSnapshot,
} from '@openlibrary/contracts';
import { CatalogService } from '../src/catalog/service.js';

import { loadConfig, parseServiceAccount } from '../src/config.js';
import { assets, ebookFiles, ebooks } from '../src/db/schema.js';
import { loadDemo } from '../src/demo.js';
import { EbooksDrive } from '../src/ebooks/drive.js';
import type { Fetch } from '../src/lookup/providers.js';
import { makeApp, ORIGIN, PASSWORD, webClient } from './helpers.js';

const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
const EMAIL = 'ebooks@project.iam.gserviceaccount.com';
const KEY = JSON.stringify({ type: 'service_account', client_email: EMAIL, private_key: PEM });
const ROOT = 'rootfolder01';
const FOLDER = 'application/vnd.google-apps.folder';
const MIN = 60_000;

type Item = {
  id: string;
  name: string;
  parents: string[];
  mimeType: string;
  md5Checksum?: string;
  sha256Checksum?: string;
  modifiedTime?: string;
  properties?: Record<string, string>;
};
type Content = { file?: Buffer; thumbnail?: Buffer };

type FakeDrive = {
  items: Map<string, Item>;
  requests: URL[];
  shared: boolean;
  fail: ((url: URL) => Response | Error | null | undefined) | null;
  assertion: string;
  /** What the files hold; the others are not what their name says. */
  contents: Map<string, Content>;
  put(id: string, name: string, opts?: { parent?: string; md5?: string; mimeType?: string }): void;
  fetch: Fetch;
};

/** A Drive with one shared folder. `fail` answers a request instead of it. */
function fakeDrive(pageSize = 1000) {
  const items = new Map<string, Item>();
  const requests: URL[] = [];
  const contents = new Map<string, Content>();
  const drive: FakeDrive = {
    items,
    requests,
    shared: true,
    fail: null,
    assertion: '',
    contents,
    put(id: string, name: string, opts: { parent?: string; md5?: string; mimeType?: string } = {}) {
      const mimeType = opts.mimeType ?? 'application/octet-stream';
      items.set(id, {
        id,
        name,
        parents: [opts.parent ?? ROOT],
        mimeType,
        md5Checksum: opts.md5 ?? `md5-${id}`,
      });
    },
    fetch: async (input, init) => {
      const url = new URL(String(input));
      requests.push(url);
      const failure = drive.fail?.(url);
      if (failure instanceof Error) throw failure;
      if (failure) return failure;
      if (url.hostname === 'oauth2.googleapis.com') {
        drive.assertion = new URLSearchParams(String(init?.body)).get('assertion') ?? '';
        return Response.json({ access_token: 'token-1', expires_in: 3600 });
      }
      expect(init?.method ?? 'GET').toBe('GET');
      const full = (i: Item) => ({
        modifiedTime: '2026-01-02T00:00:00.000Z',
        ...i,
        size: String(contents.get(i.id)?.file?.length ?? 1000),
        createdTime: '2026-01-01T00:00:00.000Z',
        webViewLink: `https://drive.google.com/file/d/${i.id}/view`,
      });
      if (url.hostname === 'lh3.googleusercontent.com')
        return new Response(
          new Uint8Array(contents.get(url.pathname.slice(1).replace(/=s\d+$/, ''))!.thumbnail!),
        );
      const one = /\/files\/([^/?]+)$/.exec(url.pathname);
      if (one) {
        if (one[1] === ROOT && drive.shared)
          return Response.json({ id: ROOT, name: 'Libros', mimeType: FOLDER });
        const item = items.get(one[1]!);
        const content = contents.get(one[1]!);
        if (item && url.searchParams.get('alt') === 'media') {
          const file = content?.file ?? Buffer.from('not a book');
          const range = new Headers(init?.headers).get('range');
          if (!range) return new Response(new Uint8Array(file));
          const [from, to] = range.slice(6).split('-').map(Number);
          return new Response(new Uint8Array(file.subarray(from, to! + 1)), { status: 206 });
        }
        if (item && url.searchParams.get('fields') === 'thumbnailLink')
          return Response.json(
            content?.thumbnail ? { thumbnailLink: `https://lh3.googleusercontent.com/${item.id}=s220` } : {},
          );
        return item ? Response.json(item) : new Response('{}', { status: 404 });
      }
      const query = url.searchParams.get('q')!;
      const marked = [...items.values()].filter((i) => i.properties?.openreader === 'comun').map(full);
      if (query.startsWith('properties has')) return Response.json({ files: marked });
      if (query.startsWith('sharedWithMe'))
        return Response.json({
          files: drive.shared
            ? [full({ id: ROOT, name: 'Libros', parents: [], mimeType: FOLDER }), ...marked]
            : [],
        });
      const parents = [...query.matchAll(/'([^']+)' in parents/g)].map((m) => m[1]!);
      const all = [...items.values()].filter((i) => i.parents.some((p) => parents.includes(p)));
      const at = Number(url.searchParams.get('pageToken') ?? 0);
      const more = at + pageSize < all.length;
      return Response.json({
        files: all.slice(at, at + pageSize).map(full),
        ...(more ? { nextPageToken: String(at + pageSize) } : {}),
      });
    },
  };
  return drive;
}

async function setup(drive = fakeDrive(), connect = true) {
  const made = await makeApp({ env: { GOOGLE_SERVICE_ACCOUNT_KEY: KEY }, fetch: drive.fetch });
  const web = await webClient(made.app);
  const scan = async (minutesLater = 0): Promise<EbookSource> => {
    made.advance(minutesLater * MIN);
    await web.post('/ebooks/source/scan');
    await made.app.ebooks.idle();
    return (await web.get('/ebooks/source')).body;
  };
  const list = async (query = ''): Promise<EbookDTO[]> => (await web.get(`/ebooks${query}`)).body.items;
  if (connect) {
    const link = `https://drive.google.com/drive/folders/${ROOT}?usp=sharing`;
    expect((await web.put('/ebooks/source', { folder: link })).status).toBe(200);
    await made.app.ebooks.idle();
  }
  return { ...made, web, scan, list, drive };
}

const titles = (items: EbookDTO[]) => items.map((b) => b.title);

describe('ebooks: the folder', () => {
  it('needs a key on the server, and a session', async () => {
    const { app } = await makeApp();
    expect((await app.inject('/api/v1/ebooks')).statusCode).toBe(401);
    const web = await webClient(app);
    expect((await web.get('/ebooks/source')).body).toMatchObject({
      available: false,
      email: null,
      folder: null,
    });
    expect((await web.put('/ebooks/source', { folder: ROOT })).status).toBe(409);
    expect((await web.post('/ebooks/source/scan')).status).toBe(409);
  });

  it('signs the request for the token with the key', async () => {
    const { drive } = await setup();
    const [head, claims, signature] = drive.assertion.split('.') as [string, string, string];
    const ok = verify(
      'RSA-SHA256',
      Buffer.from(`${head}.${claims}`),
      pair.publicKey,
      Buffer.from(signature, 'base64url'),
    );
    expect(ok).toBe(true);
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toMatchObject({
      iss: EMAIL,
      scope: 'https://www.googleapis.com/auth/drive.readonly',
    });
  });

  it('offers the shared folders and accepts a link or an id', async () => {
    const { web, app } = await setup(undefined, false);
    expect((await web.get('/ebooks/source/folders')).body.items).toEqual([{ id: ROOT, name: 'Libros' }]);
    for (const bad of ['https://example.com/drive/folders/rootfolder01', 'nope'])
      expect((await web.put('/ebooks/source', { folder: bad })).status).toBe(400);
    const missing = await web.put('/ebooks/source', { folder: 'anotherfolder' });
    expect(missing.status).toBe(400);
    expect(missing.body.detail).toContain(EMAIL);
    const r = await web.put('/ebooks/source', { folder: ROOT });
    expect(r.body).toMatchObject({ folder: { name: 'Libros' }, scanning: true, settling: true });
    await app.ebooks.idle();
  });

  it('never shows the key', async () => {
    const secret = PEM.split('\n')[5]!;
    const { web, dataDir, db } = await setup();
    for (const url of ['/ebooks/source', '/ebooks', '/ebooks/source/folders'])
      expect(JSON.stringify((await web.get(url)).body)).not.toContain(secret);
    expect(Buffer.from(db.$client.serialize()).includes(secret)).toBe(false);
    const config = loadConfig({ GOOGLE_SERVICE_ACCOUNT_KEY: KEY });
    expect(JSON.stringify(config)).not.toContain(secret);
    expect(() => loadConfig({ GOOGLE_SERVICE_ACCOUNT_KEY: KEY.replace('service_account', 'x') })).toThrow(
      /^(?!.*PRIVATE)[^]*GOOGLE_SERVICE_ACCOUNT_KEY/,
    );
    // The path of the file works too.
    const file = path.join(dataDir, 'key.json');
    fs.writeFileSync(file, KEY);
    expect(parseServiceAccount(file)?.email).toBe(EMAIL);
  });

  it('disconnecting keeps the list or deletes it', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ana Gil - Uno.epub');
    const { web, list } = await setup(drive);
    expect((await web.del('/ebooks/source')).body.folder).toBeNull();
    expect(titles(await list())).toEqual(['Uno']);
    await web.del('/ebooks/source?list=delete');
    expect(await list()).toEqual([]);
  });
});

describe('ebooks: the list', () => {
  it('has a book per title with its formats, from every folder and page', async () => {
    const drive = fakeDrive(2);
    drive.put('1', 'Orwell, George - 1984.epub');
    drive.put('2', 'George Orwell - 1984.m4b');
    drive.put('sub', 'Novelas', { mimeType: FOLDER });
    drive.put('deep', 'Le Guin', { mimeType: FOLDER, parent: 'sub' });
    drive.put('3', 'Ursula K. Le Guin - Tehanu.pdf', { parent: 'deep' });
    drive.put('4', 'cover.jpg');
    drive.put('5', 'Ana Gil - Atajo.epub', { mimeType: 'application/vnd.google-apps.shortcut' });
    const { list, web } = await setup(drive);
    const items = await list();
    expect(items).toMatchObject([
      {
        title: '1984',
        authors: ['George Orwell'],
        folderPath: '',
        formats: [{ format: 'epub' }, { format: 'm4b' }],
      },
      { title: 'Tehanu', folderPath: 'Novelas / Le Guin', addedAt: '2026-01-01T00:00:00.000Z' },
    ]);
    expect(items[0]!.formats[0]).toEqual({
      format: 'epub',
      kind: 'ebook',
      size: 1000,
      files: 1,
      link: 'https://drive.google.com/file/d/1/view',
    });
    expect((await web.get(`/ebooks/${items[1]!.id}`)).body.title).toBe('Tehanu');
    expect((await web.get('/ebooks/facets')).body).toEqual({
      kinds: [
        { kind: 'ebook', count: 1 },
        { kind: 'pdf', count: 1 },
        { kind: 'audiobook', count: 1 },
      ],
      authors: [
        { name: 'Ursula K. Le Guin', count: 1 },
        { name: 'George Orwell', count: 1 },
      ],
      ...{ favorites: 0, hidden: 0 },
    });
  });

  it('searches, filters, sorts and pages', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ángel Gil - ¿Zorro?.epub');
    drive.put('2', 'Ana Ruiz - Árbol.pdf');
    drive.put('3', 'Ana Ruiz - Mar.epub');
    const { list, web } = await setup(drive);
    expect(titles(await list())).toEqual(['Árbol', 'Mar', '¿Zorro?']);
    expect(titles(await list('?sort=author'))).toEqual(['¿Zorro?', 'Árbol', 'Mar']);
    expect(titles(await list('?q=angel zor'))).toEqual(['¿Zorro?']);
    expect(titles(await list('?q=orro'))).toEqual([]);
    expect(titles(await list('?kind=pdf'))).toEqual(['Árbol']);
    expect(titles(await list(`?author=${encodeURIComponent('Ana Ruiz')}&offset=1&limit=1`))).toEqual(['Mar']);
    expect((await web.get('/ebooks?limit=1')).body.total).toBe(3);
  });
});

describe('ebooks: following the folder', () => {
  const tables = (db: Awaited<ReturnType<typeof setup>>['db']) => [
    db.select().from(ebooks).all(),
    db.select().from(ebookFiles).all(),
  ];

  it('a look without changes writes nothing', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ana Gil - Uno.epub');
    drive.put('2', 'Ana Gil - Uno.pdf');
    const { scan, db } = await setup(drive);
    const before = tables(db);
    expect((await scan(20)).lastError).toBeNull();
    expect(tables(db)).toEqual(before);
  });

  it('renaming, moving, a new format and a new upload keep the book', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ana Gil - Uno.epub');
    const { scan, list } = await setup(drive);
    const [{ id }] = (await list()) as [EbookDTO];
    drive.put('sub', 'Novelas', { mimeType: FOLDER });
    drive.put('1', 'Ana Gil - Dos.epub', { parent: 'sub' });
    await scan();
    expect(await list()).toMatchObject([{ id, title: 'Dos', folderPath: 'Novelas' }]);
    drive.put('2', 'Gil, Ana - Dos.m4b', { parent: 'sub' });
    await scan();
    expect(await list()).toMatchObject([{ id, formats: [{ format: 'epub' }, { format: 'm4b' }] }]);
    // Deleted and uploaded again: another id, first with the same content, then with the same name.
    drive.items.delete('1');
    drive.put('3', 'Ana Gil - Tres.epub', { md5: 'md5-1' });
    drive.items.delete('2');
    await scan();
    drive.items.delete('3');
    drive.put('4', 'Ana Gil - Tres.epub');
    await scan();
    expect(await list()).toMatchObject([{ id, title: 'Tres' }]);
  });

  it('removes a book only after two looks ten minutes apart, and brings it back', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ana Gil - Uno.epub');
    drive.put('2', 'Ana Gil - Dos.epub');
    const { scan, list, advance, app } = await setup(drive);
    const id = (await list('?q=uno'))[0]!.id;
    drive.items.delete('1');
    await scan(60);
    await scan(5);
    expect(await list()).toHaveLength(2);
    // The second look comes on its own.
    advance(6 * MIN);
    app.ebooks.tick();
    await app.ebooks.idle();
    expect(titles(await list())).toEqual(['Dos']);
    drive.put('1', 'Ana Gil - Uno.epub');
    await scan();
    expect((await list('?q=uno'))[0]!.id).toBe(id);
  });

  it('forgets a missing book after a month', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ana Gil - Uno.epub');
    const { scan, db } = await setup(drive);
    drive.items.clear();
    await scan();
    await scan(11);
    await scan(29 * 24 * 60);
    expect(db.select().from(ebooks).get()!.deletedAt).toBeNull();
    await scan(2 * 24 * 60);
    expect(db.select().from(ebooks).get()!.deletedAt).not.toBeNull();
    expect(db.select().from(ebookFiles).all()).toEqual([]);
  });

  it('a failed look or an unshared folder removes nothing', async () => {
    const drive = fakeDrive(1);
    drive.put('1', 'Ana Gil - Uno.epub');
    drive.put('2', 'Ana Gil - Dos.epub');
    const { scan, db } = await setup(drive);
    const before = tables(db);
    drive.items.delete('1');
    drive.put('3', 'Ana Gil - Tres.epub');
    // Cut on the second page.
    drive.fail = (url) => (url.searchParams.get('pageToken') ? new Response('{}', { status: 400 }) : null);
    expect((await scan(60)).lastError).toContain('400');
    drive.fail = null;
    drive.shared = false;
    expect((await scan(60)).lastError).toContain(EMAIL);
    expect(tables(db)).toEqual(before);
    drive.shared = true;
    expect((await scan(60)).lastError).toBeNull();
  });

  it('asks before a large removal', async () => {
    const drive = fakeDrive();
    for (let i = 0; i < 20; i++) drive.put(`${i}`, `Ana Gil - Libro ${i}.epub`);
    const { scan, list, web, app } = await setup(drive);
    for (let i = 0; i < 12; i++) drive.items.delete(`${i}`);
    await scan();
    expect((await scan(11)).pendingRemoval).toBe(12);
    expect(await list()).toHaveLength(20);

    // "Keep the list": not asked again.
    await web.post('/ebooks/source/confirm', { action: 'keep' });
    expect((await scan(20)).pendingRemoval).toBeNull();
    expect(await list()).toHaveLength(20);

    // They come back and vanish again: asked again, and this time they go.
    for (let i = 0; i < 12; i++) drive.put(`${i}`, `Ana Gil - Libro ${i}.epub`);
    await scan();
    for (let i = 0; i < 12; i++) drive.items.delete(`${i}`);
    await scan();
    expect((await scan(11)).pendingRemoval).toBe(12);
    await web.post('/ebooks/source/confirm', { action: 'remove' });
    await app.ebooks.idle();
    expect(await list()).toHaveLength(8);
    expect((await web.get('/ebooks/source')).body).toMatchObject({ pendingRemoval: null, total: 8 });
  });

  it('two books that become one leave one', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ana Gil - Uno.epub');
    drive.put('2', 'Ana Gil - Otro.pdf');
    const { scan, list } = await setup(drive);
    drive.put('2', 'Ana Gil - Uno.pdf');
    await scan();
    expect(await list()).toMatchObject([{ title: 'Uno', formats: [{ format: 'epub' }, { format: 'pdf' }] }]);
  });

  it('the first look at a folder is followed by another', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ana Gil - Uno.epub');
    const { web, advance, app, list } = await setup(drive);
    expect((await web.get('/ebooks/source')).body).toMatchObject({ settling: true, stale: false, total: 1 });
    drive.put('2', 'Ana Gil - Dos.epub');
    advance(11 * MIN);
    app.ebooks.tick();
    await app.ebooks.idle();
    expect((await web.get('/ebooks/source')).body.settling).toBe(false);
    expect(await list()).toHaveLength(2);
    const asked = drive.requests.length;
    advance(60 * MIN);
    app.ebooks.tick();
    await app.ebooks.idle();
    // Only whether OpenReader's covers are there.
    expect(drive.requests.slice(asked).flatMap((r) => r.searchParams.get('q')?.slice(0, 14) ?? [])).toEqual([
      'properties has',
    ]);
    expect((await web.get('/ebooks/source')).body.stale).toBe(true);
  });
});

describe('ebooks: when Google is busy', () => {
  const account = parseServiceAccount(KEY)!;
  const reader = (drive: ReturnType<typeof fakeDrive>) => {
    const waits: number[] = [];
    return {
      waits,
      client: new EbooksDrive(drive.fetch, account, undefined, async (ms) => void waits.push(ms)),
    };
  };

  it('waits longer each time, then goes on', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ana Gil - Uno.epub');
    const limit = Response.json(
      { error: { errors: [{ reason: 'userRateLimitExceeded' }] } },
      { status: 403 },
    );
    const answers = [new Response('', { status: 503 }), limit, new Error('cut')];
    drive.fail = (url) => (url.pathname.endsWith('/files') ? (answers.shift() ?? null) : null);
    const { client, waits } = reader(drive);
    expect(await client.walk(ROOT)).toHaveLength(1);
    expect(waits).toEqual([1000, 2000, 4000]);
  });

  it('gives up in the end, and at once when waiting is useless', async () => {
    const drive = fakeDrive();
    const { client, waits } = reader(drive);
    drive.fail = (url) => (url.pathname.endsWith('/files') ? new Response('', { status: 429 }) : null);
    await expect(client.walk(ROOT)).rejects.toMatchObject({ key: 'errors.driveFailed' });
    expect(waits).toHaveLength(5);
    drive.fail = (url) => (url.pathname.endsWith('/files') ? new Response('{}', { status: 403 }) : null);
    await expect(client.walk(ROOT)).rejects.toMatchObject({ params: { status: 403 } });
    drive.fail = (url) =>
      url.pathname.endsWith('/token') ? Response.json({ error: 'invalid_grant' }, { status: 400 }) : null;
    await expect(reader(drive).client.walk(ROOT)).rejects.toMatchObject({ key: 'errors.ebooksKeyRejected' });
    expect(waits).toHaveLength(5);
  });

  it('does not trust an incomplete answer', async () => {
    const drive = fakeDrive();
    drive.fail = (url) =>
      url.pathname.endsWith('/files') ? Response.json({ files: [], incompleteSearch: true }) : null;
    await expect(reader(drive).client.walk(ROOT)).rejects.toMatchObject({ key: 'errors.driveFailed' });
  });
});

const picture = (colour: string) =>
  sharp({ create: { width: 60, height: 90, channels: 3, background: '#fff' } })
    .composite([
      {
        input: Buffer.from(
          `<svg width="60" height="40"><rect width="60" height="40" fill="${colour}"/></svg>`,
        ),
      },
    ])
    .png()
    .toBuffer();
const epub = (metadata: string, cover?: Buffer) =>
  Buffer.from(
    zipSync({
      'META-INF/container.xml': strToU8('<container><rootfile full-path="a.opf"/></container>'),
      'a.opf': strToU8(
        `<package><metadata>${metadata}</metadata><manifest><item id="cover" href="c.png" media-type="image/png"/></manifest></package>`,
      ),
      ...(cover ? { 'c.png': cover } : {}),
    }),
  );
const DATA = '<dc:title>UNO</dc:title><dc:creator>Ana Gil</dc:creator><dc:language>es</dc:language>';

describe('ebooks: data and covers from the files', () => {
  it('reads each file once, and again only when its content changes', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Gil - Uno.epub');
    drive.contents.set('1', { file: epub(DATA, await picture('red')) });
    const { list, scan, web, db } = await setup(drive);
    const media = () => drive.requests.filter((u) => u.searchParams.get('alt') === 'media').length;
    const [before] = (await list()) as [EbookDTO];
    expect(before).toMatchObject({ title: 'Uno', authors: ['Ana Gil'], language: 'es', ownerFields: [] });
    expect(db.select().from(assets).get()).toMatchObject({ id: before.coverAssetId, width: 60 });
    expect((await web.get('/ebooks/source')).body.unread).toBe(0);

    const asked = media();
    // A new name, and the same file uploaded again: nothing to read.
    drive.items.delete('1');
    drive.put('2', 'Gil - Dos.epub', { md5: 'md5-1' });
    await scan();
    expect(await list()).toMatchObject([
      { title: 'Dos', authors: ['Ana Gil'], coverAssetId: before.coverAssetId },
    ]);
    expect(media()).toBe(asked);

    drive.put('2', 'Gil - Dos.epub', { md5: 'another' });
    drive.contents.set('2', { file: epub(DATA.replace('>es<', '>en<'), await picture('blue')) });
    await scan();
    const [after] = (await list()) as [EbookDTO];
    expect(after.language).toBe('en');
    expect(after.coverAssetId).not.toBe(before.coverAssetId);
  });

  it('takes the first page of a PDF, unless it is blank', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ana Gil - Uno.pdf');
    drive.put('2', 'Ana Gil - Dos.pdf');
    drive.put('3', 'Ana Gil - Tres.pdf');
    drive.contents.set('1', { thumbnail: await picture('red') });
    drive.contents.set('2', { thumbnail: await picture('white') });
    const { list } = await setup(drive);
    expect((await list()).map((b) => [b.title, !!b.coverAssetId])).toEqual([
      ['Dos', false],
      ['Tres', false],
      ['Uno', true],
    ]);
    expect(drive.requests.some((u) => u.pathname === '/1=s1200')).toBe(true);
  });

  it('a broken file keeps the data of its name and is not tried again', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ana Gil - Uno.epub');
    const { list, scan } = await setup(drive);
    const asked = drive.requests.length;
    expect(await list()).toMatchObject([{ title: 'Uno', coverAssetId: null }]);
    await scan(20);
    expect(drive.requests.slice(asked).some((u) => u.searchParams.get('alt') === 'media')).toBe(false);
  });

  it('goes on later when Google fails', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ana Gil - Uno.epub');
    drive.contents.set('1', { file: epub(DATA) });
    drive.fail = (url) =>
      url.searchParams.get('alt') ? Response.json({ error: 'invalid' }, { status: 401 }) : null;
    const { list, web, app, advance } = await setup(drive);
    expect((await web.get('/ebooks/source')).body).toMatchObject({ unread: 1, lastError: null });
    drive.fail = null;
    app.ebooks.tick();
    await app.ebooks.idle();
    expect((await list())[0]!.language).toBeNull();
    advance(31 * MIN);
    app.ebooks.tick();
    await app.ebooks.idle();
    expect((await list())[0]!.language).toBe('es');
  });
});

describe('ebooks: corrections', () => {
  it('survive every look and go back to the file on request', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ana Gil - Uno.epub');
    drive.contents.set('1', { file: epub(DATA, await picture('red')) });
    const { list, scan, web, app } = await setup(drive);
    const [{ id, coverAssetId }] = (await list()) as [EbookDTO];
    const upload = await app.inject({
      ...{ method: 'POST', url: '/api/v1/assets', payload: await picture('green') },
      headers: { origin: ORIGIN, 'content-type': 'image/png' },
      cookies: { ol_session: web.token },
    });
    const own = upload.json().id as string;
    const fields = { title: '  El uno ', authors: ['Eva Sol'], isbn13: '84-376-0494-X', coverAssetId: own };
    const r = await web.patch(`/ebooks/${id}`, { fields: { ...fields, language: 'es' } });
    expect(r.body).toMatchObject({ title: 'El uno', isbn13: '9788437604947', coverAssetId: own });
    // The language was already that one: it is not a correction.
    expect(r.body.ownerFields).toEqual(['authors', 'coverAssetId', 'isbn13', 'title']);

    drive.put('1', 'Ana Gil - Otro.epub', { md5: 'new' });
    await scan();
    expect(await list('?q=eva')).toMatchObject([
      { id, title: 'El uno', authors: ['Eva Sol'], coverAssetId: own },
    ]);

    const back = await web.patch(`/ebooks/${id}`, { useFile: ['title', 'coverAssetId'] });
    expect(back.body).toMatchObject({ title: 'Otro', coverAssetId, authors: ['Eva Sol'] });
    expect(back.body.ownerFields).toEqual(['authors', 'isbn13']);
  });

  it('are checked', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ana Gil - Uno.epub');
    const { list, web } = await setup(drive);
    const [{ id }] = (await list()) as [EbookDTO];
    const patch = async (body: object, to = id) => (await web.patch(`/ebooks/${to}`, body)).status;
    expect(await patch({ fields: { title: ' ' } })).toBe(400);
    expect(await patch({ fields: { isbn13: '123' } })).toBe(400);
    expect(await patch({ fields: { coverAssetId: 'a'.repeat(64) } })).toBe(400);
    expect(await patch({ useFile: ['formats'] })).toBe(400);
    expect(await patch({ fields: { title: 'x' } }, uuidv7())).toBe(404);
    expect((await list())[0]!.ownerFields).toEqual([]);
  });
});

describe('ebooks: marks', () => {
  it("favorites, notes and hidden books are the owner's, not corrections, and survive every look", async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ana Gil - Uno.epub');
    drive.put('2', 'Ana Gil - Dos.pdf');
    drive.put('3', 'Factura.pdf');
    const { web, scan, list } = await setup(drive);
    const id = Object.fromEntries((await list()).map((b) => [b.title, b.id]));
    const first = await web.patch(`/ebooks/${id.Uno}`, {
      fields: { favorite: true, notes: ' Para el tren ' },
    });
    expect(first.body).toMatchObject({ favorite: true, notes: 'Para el tren', ownerFields: [] });
    await web.patch(`/ebooks/${id.Factura}`, { fields: { hidden: true } });

    drive.put('1', 'Ana Gil - Uno y medio.epub');
    await scan();
    await scan(11);
    const titles = async (q: string) =>
      (await web.get(`/ebooks?${q}`)).body.items.map((b: EbookDTO) => b.title);
    expect(await titles('')).toEqual(['Dos', 'Uno y medio']);
    expect(await titles('favorite=true')).toEqual(['Uno y medio']);
    expect(await titles('hidden=true')).toEqual(['Factura']);
    expect((await web.get(`/ebooks/${id.Uno}`)).body.notes).toBe('Para el tren');
    // A hidden book still opens, so it can be shown again.
    expect((await web.get(`/ebooks/${id.Factura}`)).status).toBe(200);
    expect((await web.get('/ebooks/facets')).body).toMatchObject({
      kinds: [
        { kind: 'ebook', count: 1 },
        { kind: 'pdf', count: 1 },
      ],
      ...{ favorites: 1, hidden: 1 },
    });
    expect((await web.get('/ebooks/facets?hidden=true')).body).toMatchObject({
      kinds: [{ kind: 'pdf', count: 1 }],
      ...{ authors: [], favorites: 0, hidden: 1 },
    });
    expect((await web.get('/ebooks/source')).body).toMatchObject({ total: 3, hidden: 1 });

    await web.patch(`/ebooks/${id.Factura}`, { fields: { hidden: false } });
    expect(await titles('')).toHaveLength(3);
    expect((await web.patch(`/ebooks/${id.Uno}`, { useFile: ['notes'] })).status).toBe(400);
    expect((await web.patch(`/ebooks/${id.Uno}`, { fields: { notes: 'x'.repeat(5001) } })).status).toBe(400);
  });
});

describe('ebooks: also on paper', () => {
  it('follows the copies of the library, and answers from both sides', async () => {
    const drive = fakeDrive();
    drive.put('1', 'George Orwell - 1984.epub');
    drive.put('2', 'George Orwell - 1984 (apuntes).pdf');
    drive.put('3', 'Ana Gil - Uno.epub');
    const { web, list } = await setup(drive);
    expect((await list()).map((b) => b.paper)).toEqual([null, null, null]);

    const made = await web.post('/books', {
      work: { title: '1984', authors: ['George Orwell'] },
      edition: {},
      copy: {},
    });
    const work = made.body.work.id as string;
    const byTitle = async () => Object.fromEntries((await list()).map((b) => [b.title, b]));
    const book = (await byTitle())['1984']!;
    expect(book.paper).toBe(work);
    expect((await byTitle()).Uno!.paper).toBeNull();
    expect((await web.get(`/ebooks/${book.id}`)).body.paper).toBe(work);
    expect(titles(await list(`?work=${work}`))).toEqual(['1984']);
    expect((await web.get('/ebooks?work=nope')).status).toBe(400);

    // A hidden ebook is not offered from the book on paper.
    const hide = (hidden: boolean) => web.patch(`/ebooks/${book.id}`, { fields: { hidden } });
    expect((await hide(true)).body.paper).toBe(work);
    expect(await list(`?work=${work}`)).toEqual([]);
    await hide(false);

    // A book given away is no longer on paper.
    const copy = made.body.editions[0].copies[0];
    const retired = await web.patch(`/copies/${copy.id}`, {
      baseVersion: copy.version,
      fields: { status: 'retired', retiredReason: 'gifted' },
    });
    expect(retired.status).toBe(200);
    expect((await byTitle())['1984']!.paper).toBeNull();
    expect(await list(`?work=${work}`)).toEqual([]);
  });
});

describe('ebooks: sync', () => {
  /** A phone: its own session, with what the server sends since the last time it asked. */
  async function phone(app: Awaited<ReturnType<typeof setup>>['app'], name = 'Pixel') {
    const reg = await app.inject({
      ...{ method: 'POST', url: '/api/v1/auth/devices' },
      payload: { password: PASSWORD, name, platform: 'android' },
    });
    const headers = { authorization: `Bearer ${reg.json().token}` };
    const get = async (url: string) => (await app.inject({ url: `/api/v1/sync${url}`, headers })).json();
    const first = (await get('/snapshot')) as SyncSnapshot;
    let cursor = first.cursor;
    return {
      first,
      pull: async () => {
        const page = (await get(`/pull?since=${cursor}&epoch=${first.epoch}`)) as SyncPullPage;
        cursor = page.cursor;
        return page;
      },
      correct: async (id: string, patch: object, opId = uuidv7()) => {
        const op = { opId, type: 'ebook.update', id, patch };
        const payload = { epoch: first.epoch, ops: [op] };
        const r = await app.inject({ method: 'POST', url: '/api/v1/sync/push', headers, payload });
        return (r.json().results as SyncOpResult[])[0]!;
      },
    };
  }

  it('sends the list, what changes in the folder and what leaves it', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ana Gil - Uno.epub');
    drive.put('2', 'Ana Gil - Dos.pdf');
    const { app, scan } = await setup(drive);
    const { first, pull } = await phone(app);
    expect(first.ebooks.map((b) => b.title).sort()).toEqual(['Dos', 'Uno']);
    expect(first.ebooks[0]).not.toHaveProperty('sortTitle');
    const id = first.ebooks.find((b) => b.title === 'Uno')!.id;

    await scan(60);
    expect(await pull()).toMatchObject({ ebooks: [], deleted: [] });

    drive.put('1', 'Ana Gil - Uno y medio.epub');
    drive.put('3', 'Eva Sol - Tres.m4b');
    await scan();
    expect((await pull()).ebooks.map((b) => b.title)).toEqual(['Uno y medio', 'Tres']);

    drive.items.delete('1');
    await scan();
    await scan(11);
    expect(await pull()).toMatchObject({ ebooks: [], deleted: [{ entity: 'ebook', id }] });
    expect((await phone(app, 'Other')).first.ebooks).toHaveLength(2);

    drive.put('1', 'Ana Gil - Uno y medio.epub');
    await scan();
    expect(await pull()).toMatchObject({ ebooks: [{ id }], deleted: [] });
  });

  it('disconnecting with "delete the list" empties the devices too', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ana Gil - Uno.epub');
    const { app, web } = await setup(drive);
    const { pull } = await phone(app);
    await web.del('/ebooks/source?list=delete');
    expect((await pull()).deleted).toMatchObject([{ entity: 'ebook' }]);
  });

  it('applies a correction made offline once, over whatever the files said meanwhile', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ana Gil - Uno.epub');
    const { app, scan, list } = await setup(drive);
    const { first, correct, pull } = await phone(app);
    const { id, version } = first.ebooks[0]!;
    drive.put('1', 'Ana Gil - Otro.epub');
    await scan();

    const patch = { baseVersion: version, fields: { title: 'Mío' } };
    const opId = uuidv7();
    expect(await correct(id, patch, opId)).toMatchObject({ status: 'applied' });
    expect(await correct(id, patch, opId)).toMatchObject({ status: 'duplicate' });
    expect(await list()).toMatchObject([{ title: 'Mío', ownerFields: ['title'] }]);

    expect(await correct(id, { baseVersion: version, fields: {}, useFile: ['title'] })).toMatchObject({
      status: 'applied',
    });
    expect((await pull()).ebooks).toMatchObject([{ title: 'Otro', ownerFields: [] }]);
  });

  it('marks made offline reach the server and the other devices', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ana Gil - Uno.epub');
    const { app, list } = await setup(drive);
    const [one, two] = [await phone(app), await phone(app, 'Tablet')];
    const { id, version } = one.first.ebooks[0]!;
    expect(one.first.ebooks[0]).toMatchObject({ favorite: false, hidden: false, notes: '' });
    const fields = { favorite: true, hidden: true, notes: 'Mía' };
    expect((await one.correct(id, { baseVersion: version, fields })).status).toBe('applied');
    // A hidden book stays on the devices: it is their list that leaves it out.
    expect(await two.pull()).toMatchObject({ ebooks: [{ id, ...fields, ownerFields: [] }], deleted: [] });
    expect(await list()).toEqual([]);
  });

  it('two devices that correct the same field are a conflict; other fields are not', async () => {
    const drive = fakeDrive();
    drive.put('1', 'Ana Gil - Uno.epub');
    const { app, web, list } = await setup(drive);
    const { first, correct } = await phone(app);
    const { id, version: baseVersion } = first.ebooks[0]!;
    await web.patch(`/ebooks/${id}`, { fields: { title: 'De la web' } });

    const fields = { title: 'Del móvil', publisher: 'Mía' };
    expect(await correct(id, { baseVersion, fields })).toMatchObject({
      status: 'conflict',
      conflicts: [{ field: 'title', current: 'De la web', yours: 'Del móvil' }],
    });
    expect(await list()).toMatchObject([{ title: 'De la web', publisher: null }]);
    expect(await correct(id, { baseVersion, fields: { publisher: 'Mía' } })).toMatchObject({
      status: 'applied',
    });
    // Its own earlier change is not a conflict.
    expect(await correct(id, { baseVersion, fields: { publisher: 'Otra' } })).toMatchObject({
      status: 'applied',
    });
    expect(await correct(id, { baseVersion: 99, fields })).toMatchObject({ status: 'rejected' });
    expect(await correct(uuidv7(), { baseVersion, fields })).toMatchObject({ status: 'rejected' });
  });
});

describe('ebooks: export and import', () => {
  type Made = Awaited<ReturnType<typeof setup>>;
  const exported = async ({ app, web }: Made, as: 'full' | 'json' = 'full') =>
    (await app.inject({ url: `/api/v1/export/${as}`, cookies: { ol_session: web.token } })).rawPayload;
  const bring = async ({ app, web }: Made, payload: Buffer, dryRun = false): Promise<ImportReport> =>
    (
      await app.inject({
        ...{ method: 'POST', url: `/api/v1/import?dryRun=${dryRun}`, payload },
        headers: { origin: ORIGIN, 'content-type': 'application/octet-stream' },
        cookies: { ol_session: web.token },
      })
    ).json();
  const fields = ({ id: _id, ...b }: EbookDTO) => b;

  /** A folder with a cover and data to read, and what the owner wrote on two of its books. */
  async function owned() {
    const drive = fakeDrive();
    drive.put('a1', 'Ana Gil - Uno.epub');
    drive.put('a2', 'Ana Gil - Uno.m4b');
    drive.put('b1', 'Beto Paz - Dos.pdf');
    drive.put('c1', 'Carla Sol - Tres.epub');
    drive.contents.set('a1', {
      file: epub('<dc:publisher>Cátedra</dc:publisher>', await picture('#223344')),
    });
    const made = await setup(drive);
    const [uno, dos] = await made.list('?sort=author');
    const patch = (id: string, f: object) => made.web.patch(`/ebooks/${id}`, { fields: f });
    expect((await patch(uno!.id, { title: 'Uno (corregido)', favorite: true, notes: 'Mía' })).status).toBe(
      200,
    );
    expect((await patch(dos!.id, { hidden: true })).status).toBe(200);
    const all = async (m: Made) => [...(await m.list()), ...(await m.list('?hidden=true'))];
    return { drive, made, all };
  }

  it('a new installation gets the same list, and the folder does not have to be read again', async () => {
    const { drive, made, all } = await owned();
    const before = await all(made);
    expect(before.map((b) => b.publisher)).toContain('Cátedra');
    const zip = await exported(made);

    const target = await setup(drive, false);
    const dry = await bring(target, zip, true);
    expect(dry.counts.ebooks).toEqual({ created: 3, duplicates: 0, invalid: 0 });
    expect(dry.issues).toEqual([]);
    expect(await all(target)).toEqual([]);
    expect((await bring(target, zip)).counts).toEqual(dry.counts);
    expect(await all(target)).toEqual(before);
    const cover = before.find((b) => b.coverAssetId)!.coverAssetId!;
    const image = { url: `/api/v1/assets/${cover}`, cookies: { ol_session: target.web.token } };
    expect((await target.app.inject(image)).statusCode).toBe(200);

    // Connected again: the same books, and nothing is downloaded.
    drive.requests.length = 0;
    await target.web.put('/ebooks/source', { folder: ROOT });
    await target.app.ebooks.idle();
    expect(await all(target)).toEqual(before);
    expect(drive.requests.filter((u) => u.searchParams.get('alt') === 'media')).toEqual([]);

    const again = await bring(target, zip);
    expect(again.counts.ebooks).toEqual({ created: 0, duplicates: 3, invalid: 0 });
  });

  it('a list made again gets the corrections and marks back, without losing newer ones', async () => {
    const { drive, made, all } = await owned();
    const before = await all(made);
    const zip = await exported(made);
    const target = await setup(drive);
    const dos = (await target.list()).find((b) => b.title === 'Dos')!;
    await target.web.patch(`/ebooks/${dos.id}`, { fields: { notes: 'Nueva', publisher: 'Mi editorial' } });

    const r = await bring(target, zip);
    expect(r.counts.ebooks).toEqual({ created: 0, updated: 2, duplicates: 1, invalid: 0 });
    const after = await all(target);
    const by = (list: EbookDTO[], title: string) => fields(list.find((b) => b.title === title)!);
    expect(by(after, 'Uno (corregido)')).toEqual(by(before, 'Uno (corregido)'));
    expect(by(after, 'Dos')).toMatchObject({ hidden: true, notes: 'Nueva', publisher: 'Mi editorial' });
    expect(after.some((b) => before.some((x) => x.id === b.id))).toBe(false);
    expect((await bring(target, zip)).counts.ebooks).toEqual({ created: 0, duplicates: 3, invalid: 0 });
  });

  it('a file uploaded again is known by its content', async () => {
    const { made } = await owned();
    const zip = await exported(made);
    const other = fakeDrive();
    other.put('z9', 'otro nombre.epub', { md5: 'md5-a1' });
    const target = await setup(other);
    const r = await bring(target, zip);
    expect(r.counts.ebooks).toEqual({ created: 2, updated: 1, duplicates: 0, invalid: 0 });
    expect((await target.list()).map((b) => b.title)).toContain('Uno (corregido)');
  });

  it('two books with the same content stay two', async () => {
    const twins = (prefix: string) => {
      const drive = fakeDrive();
      drive.put(`${prefix}1`, 'Ana Gil - Uno.epub', { md5: 'same' });
      drive.put(`${prefix}2`, 'Beto Paz - Dos.epub', { md5: 'same' });
      return drive;
    };
    const made = await setup(twins('a'));
    for (const b of await made.list())
      await made.web.patch(`/ebooks/${b.id}`, { fields: { notes: b.title } });
    const zip = await exported(made);
    const clean = await setup(undefined, false);
    expect((await bring(clean, zip)).counts.ebooks).toEqual({ created: 2, duplicates: 0, invalid: 0 });
    expect(await clean.list()).toEqual(await made.list());
    // Uploaded again: each one gets the notes of one of them.
    const again = await setup(twins('b'));
    expect((await bring(again, zip)).counts.ebooks).toMatchObject({ created: 0, updated: 2 });
    expect((await again.list()).map((b) => b.notes).sort()).toEqual(['Dos', 'Uno']);
  });

  it('brings back a list that was deleted, under new ids that the phones receive', async () => {
    const { made, all } = await owned();
    const before = await all(made);
    const zip = await exported(made);
    expect((await made.web.del('/ebooks/source?list=delete')).status).toBeLessThan(300);
    expect(await all(made)).toEqual([]);
    expect((await bring(made, zip)).counts.ebooks).toEqual({ created: 3, duplicates: 0, invalid: 0 });
    const after = await all(made);
    expect(after.map(fields)).toEqual(before.map(fields));
    const reg = await made.app.inject({
      ...{ method: 'POST', url: '/api/v1/auth/devices' },
      payload: { password: PASSWORD, name: 'Pixel', platform: 'android' },
    });
    const headers = { authorization: `Bearer ${reg.json().token}` };
    const snap = (await made.app.inject({ url: '/api/v1/sync/snapshot', headers })).json() as SyncSnapshot;
    expect(snap.ebooks.map((b) => b.id).sort()).toEqual(after.map((b) => b.id).sort());
  });

  it('without the covers they are read again, and bad rows are told apart', async () => {
    const { drive, made } = await owned();
    const lib = JSON.parse((await exported(made, 'json')).toString());
    const [uno] = lib.ebooks;
    expect(uno).not.toHaveProperty('sortTitle');
    expect(JSON.stringify(lib)).not.toContain('PRIVATE KEY');
    lib.ebooks.push(
      { ...uno, id: uuidv7(), files: [] },
      { ...uno, id: uuidv7(), files: [{ ...uno.files[0], id: 'x1', md5: null, name: 'carta.docx' }] },
      {
        ...uno,
        id: uuidv7(),
        files: [{ ...uno.files[0], id: 'x2', md5: null, link: 'javascript:alert(1)' }],
      },
      { ...uno, id: uuidv7(), corrections: { title: '' } },
    );
    const target = await setup(drive, false);
    const r = await bring(target, Buffer.from(JSON.stringify(lib)));
    expect(r.counts.ebooks).toEqual({ created: 3, duplicates: 0, invalid: 4 });
    expect(r.issues.filter((i) => i.kind === 'warning').map((i) => i.message)).toEqual([
      'Its cover is not in the file: imported without a cover.',
    ]);
    expect((await target.list()).map((b) => b.coverAssetId)).toEqual([null, null]);
    await target.web.put('/ebooks/source', { folder: ROOT });
    await target.app.ebooks.idle();
    expect((await target.list()).filter((b) => b.coverAssetId)).toHaveLength(1);
  });
});

describe('ebooks: the sample data', () => {
  it('goes away when a real folder is connected, once it is confirmed', async () => {
    const made = await setup(undefined, false);
    loadDemo(new CatalogService(made.db), made.app.ebooks, 'en');
    made.drive.put('f1', 'Ana Gil - Uno.epub');
    await made.web.put('/ebooks/source', { folder: `https://drive.google.com/drive/folders/${ROOT}` });
    await made.app.ebooks.idle();
    expect(titles(await made.list())).toContain('Uno');
    let source = await made.scan(24 * 60);
    for (let i = 0; i < 3 && !source.pendingRemoval; i++) source = await made.scan(24 * 60);
    expect(source.pendingRemoval).toBe(12);
    await made.web.post('/ebooks/source/confirm', { action: 'remove' });
    await made.app.ebooks.idle();
    expect(titles(await made.list())).toEqual(['Uno']);
  });
});

describe('ebooks: the covers chosen in OpenReader', () => {
  const picture = (seed: number) =>
    sharp({ create: { width: 300, height: 450, channels: 3, background: '#fff', noise: noise(seed) } })
      .jpeg()
      .toBuffer();
  const noise = (seed: number) => ({ type: 'gaussian' as const, mean: 60 + seed * 40, sigma: 40 });
  const SHA = 'a'.repeat(64);
  const PLACE = 'openreader-comun';

  /** Two books, and OpenReader's folder with what it says of the first one. */
  function withReader() {
    const drive = fakeDrive();
    drive.put('orwell-file', 'George Orwell - 1984.m4b');
    drive.items.get('orwell-file')!.sha256Checksum = SHA;
    drive.put('homero-file', 'Homero - Odisea.m4b');
    let n = 0;
    const file = (id: string, name: string, content: unknown) => {
      drive.put(id, name, { parent: PLACE, mimeType: 'application/json', md5: `v${++n}` });
      drive.contents.set(id, { file: Buffer.from(JSON.stringify(content)) });
    };
    const share = () => {
      drive.put(PLACE, 'Común', { parent: 'elsewhere', mimeType: FOLDER });
      drive.items.get(PLACE)!.properties = { openreader: 'comun' };
    };
    /** As the app does: the cover first and the index last. */
    const choose = (cover: Buffer | null, ownCover: boolean | null = true) => {
      file('cover-1', `libro-${SHA}.json`, { ink: {}, ...(cover && { cover: cover.toString('base64') }) });
      const book = { title: '1984', author: 'George Orwell', ownCover, coverAt: ++n };
      file('index', 'biblioteca.json', { version: 1, books: { [SHA]: book, ['b'.repeat(64)]: book } });
    };
    return { drive, share, choose };
  }
  const orwell = (items: EbookDTO[]) => items.find((b) => b.title === '1984')!;

  it('shows them, follows the changes and goes back to the one of the file', async () => {
    const { drive, share, choose } = withReader();
    const { scan, list, app, advance, web } = await setup(drive);
    expect((await scan(11)).openReader).toBeNull();
    share();
    choose(await picture(1));
    expect((await scan()).openReader).toMatchObject({ covers: 1 });
    const first = orwell(await list());
    expect(first).toMatchObject({ coverAssetId: expect.any(String), ownerFields: [] });
    expect((await list()).filter((b) => b.coverAssetId)).toHaveLength(1);

    // Between complete looks, a short one finds the new cover.
    const seq = (await web.get('/sync/snapshot')).body as SyncSnapshot;
    choose(await picture(2));
    advance(11 * MIN);
    const asked = drive.requests.length;
    app.ebooks.tick();
    await app.ebooks.idle();
    expect(drive.requests.slice(asked).some((r) => r.searchParams.get('q')?.includes(ROOT))).toBe(false);
    const second = orwell(await list());
    expect(second.coverAssetId).not.toBe(first.coverAssetId);
    const pulled = (await web.get(`/sync/pull?since=${seq.cursor}&epoch=${seq.epoch}`)).body as SyncPullPage;
    expect(pulled.ebooks.map((b) => b.coverAssetId)).toEqual([second.coverAssetId]);

    choose(null, null);
    expect((await scan(11)).openReader).toMatchObject({ covers: 0 });
    expect(orwell(await list()).coverAssetId).toBeNull();
  });

  it('asks for nothing more while nothing changes there', async () => {
    const { drive, share, choose } = withReader();
    share();
    choose(await picture(1));
    const { app, advance } = await setup(drive);
    // The second look at a new folder.
    advance(11 * MIN);
    app.ebooks.tick();
    await app.ebooks.idle();
    const asked = drive.requests.length;
    app.ebooks.tick();
    expect(drive.requests).toHaveLength(asked);
    advance(11 * MIN);
    app.ebooks.tick();
    await app.ebooks.idle();
    expect(drive.requests.slice(asked).filter((r) => r.searchParams.get('alt') === 'media')).toEqual([]);
  });

  it('the cover chosen here wins, and "use the file" goes back to the one of OpenReader', async () => {
    const { drive, share, choose } = withReader();
    share();
    choose(await picture(1));
    const { list, web, scan } = await setup(drive);
    const b = orwell(await list());
    await web.patch(`/ebooks/${b.id}`, { fields: { coverAssetId: null } });
    choose(await picture(2));
    await scan(11);
    expect(orwell(await list())).toMatchObject({ coverAssetId: null, ownerFields: ['coverAssetId'] });
    await web.patch(`/ebooks/${b.id}`, { useFile: ['coverAssetId'] });
    const after = orwell(await list()).coverAssetId;
    expect(after).toEqual(expect.any(String));
    expect(after).not.toBe(b.coverAssetId);
  });

  it('keeps what it has when the folder, a file or Google fails', async () => {
    const { drive, share, choose } = withReader();
    share();
    choose(await picture(1));
    const { list, scan } = await setup(drive);
    const { coverAssetId } = orwell(await list());
    const kept = async () => {
      expect((await scan(11)).lastError).toBeNull();
      expect(orwell(await list()).coverAssetId).toBe(coverAssetId);
    };
    drive.contents.set('index', { file: Buffer.from('{"version":2,"books":{}}') });
    await kept();
    choose(await picture(2));
    drive.fail = (url) => (url.pathname.endsWith('/cover-1') ? new Response('{}', { status: 404 }) : null);
    await kept();
    drive.items.delete('cover-1');
    drive.fail = null;
    await kept();
    drive.items.delete(PLACE);
    await kept();
  });

  it('forgets the cover when the file is another one, and does not offer that folder for the books', async () => {
    const { drive, share, choose } = withReader();
    share();
    choose(await picture(1));
    const { list, scan, web } = await setup(drive);
    expect((await web.get('/ebooks/source/folders')).body.items).toEqual([{ id: ROOT, name: 'Libros' }]);
    const item = drive.items.get('orwell-file')!;
    Object.assign(item, { sha256Checksum: 'c'.repeat(64), md5Checksum: 'other' });
    await scan(11);
    expect(orwell(await list()).coverAssetId).toBeNull();
  });
});
