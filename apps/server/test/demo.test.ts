import { describe, expect, it } from 'vitest';
import type { EbookDTO } from '@openlibrary/contracts';
import { loadDemo } from '../src/demo.js';
import { CatalogService } from '../src/catalog/service.js';
import { makeApp, webClient } from './helpers.js';

async function demo(lang: 'en' | 'es') {
  const made = await makeApp();
  const load = () => loadDemo(new CatalogService(made.db), made.app.ebooks, lang);
  const loaded = load();
  const web = await webClient(made.app);
  const list = async (query = ''): Promise<EbookDTO[]> => (await web.get(`/ebooks${query}`)).body.items;
  return { ...made, load, loaded, web, list };
}

describe('sample data', () => {
  it('has ebooks that show what the section does, without Drive', async () => {
    const { loaded, list, web } = await demo('en');
    expect(loaded).toEqual({ locations: 15, books: 12, ebooks: 12 });
    const books = await list();
    expect(books).toHaveLength(11);
    const paper = books.filter((b) => b.paper).map((b) => b.title);
    expect(paper.sort()).toEqual(['Dune', 'La Regenta']);
    expect(books.filter((b) => b.favorite)).toHaveLength(2);
    expect(books.find((b) => b.title === 'Cuentos')).toMatchObject({
      authors: ['Edgar Allan Poe'],
      ownerFields: ['authors', 'language', 'title'],
    });
    expect(books.find((b) => b.title === 'Fundación e Imperio')).toMatchObject({ seriesIndex: 2 });
    expect(books.find((b) => b.title === 'Pro Git')!.authors).toEqual(['Scott Chacon', 'Ben Straub']);
    // There is nothing to open.
    expect(books.flatMap((b) => b.formats).every((f) => f.link === null)).toBe(true);
    expect((await list('?hidden=true')).map((b) => b.title)).toEqual(['Washing machine manual']);
    const { digital } = (await web.get('/stats')).body;
    expect(digital).toMatchObject({ books: 11, alsoPaper: 2 });
    expect(digital.kinds.map((k: { kind: string }) => k.kind).sort()).toEqual([
      'audiobook',
      'comic',
      'ebook',
      'pdf',
    ]);
    expect((await web.get('/ebooks/source')).body).toMatchObject({ folder: null, unread: 0, total: 12 });
  });

  it('is in Spanish too, and is loaded only once', async () => {
    const { list, load } = await demo('es');
    expect((await list('?hidden=true')).map((b) => b.title)).toEqual(['Manual de la lavadora']);
    expect((await list()).find((b) => b.title === 'The Time Machine')!.folderPath).toBe('Audiolibros');
    expect(load).toThrow('not empty');
  });

  it("is not mixed with the owner's ebooks", async () => {
    const { db, app, load } = await demo('en');
    // Their paper library is empty.
    db.$client.exec('DELETE FROM copies; DELETE FROM editions; DELETE FROM works; DELETE FROM locations;');
    expect(load).toThrow('ebooks already');
    expect(new CatalogService(db).locationTree().items).toEqual([]);
    await app.close();
  });
});
