import { generateKeyPairSync, verify } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { EbookDTO, EbookSource } from '@openlibrary/contracts';
import { loadConfig, parseServiceAccount } from '../src/config.js';
import { ebookFiles, ebooks } from '../src/db/schema.js';
import { EbooksDrive } from '../src/ebooks/drive.js';
import type { Fetch } from '../src/lookup/providers.js';
import { makeApp, webClient } from './helpers.js';

const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
const EMAIL = 'ebooks@project.iam.gserviceaccount.com';
const KEY = JSON.stringify({ type: 'service_account', client_email: EMAIL, private_key: PEM });
const ROOT = 'rootfolder01';
const FOLDER = 'application/vnd.google-apps.folder';
const MIN = 60_000;

type Item = { id: string; name: string; parents: string[]; mimeType: string; md5Checksum?: string };

type FakeDrive = {
  items: Map<string, Item>;
  requests: URL[];
  shared: boolean;
  fail: ((url: URL) => Response | Error | null | undefined) | null;
  assertion: string;
  put(id: string, name: string, opts?: { parent?: string; md5?: string; mimeType?: string }): void;
  fetch: Fetch;
};

/** A Drive with one shared folder. `fail` answers a request instead of it. */
function fakeDrive(pageSize = 1000) {
  const items = new Map<string, Item>();
  const requests: URL[] = [];
  const drive: FakeDrive = {
    items,
    requests,
    shared: true,
    fail: null,
    assertion: '',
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
        ...i,
        size: '1000',
        createdTime: '2026-01-01T00:00:00.000Z',
        modifiedTime: '2026-01-02T00:00:00.000Z',
        webViewLink: `https://drive.google.com/file/d/${i.id}/view`,
      });
      const one = /\/files\/([^/?]+)$/.exec(url.pathname);
      if (one) {
        if (one[1] === ROOT && drive.shared)
          return Response.json({ id: ROOT, name: 'Libros', mimeType: FOLDER });
        const item = items.get(one[1]!);
        return item ? Response.json(item) : new Response('{}', { status: 404 });
      }
      const query = url.searchParams.get('q')!;
      if (query.startsWith('sharedWithMe'))
        return Response.json({
          files: drive.shared ? [full({ id: ROOT, name: 'Libros', parents: [], mimeType: FOLDER })] : [],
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
    expect(drive.requests).toHaveLength(asked);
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
