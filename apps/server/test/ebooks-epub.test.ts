import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { describe as describeBook } from '../src/ebooks/describe.js';
import { BadFileError, readEpub, type FileData } from '../src/ebooks/epub.js';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
const container = (path: string) =>
  `<?xml version="1.0"?><container><rootfiles><rootfile full-path="${path}"/></rootfiles></container>`;
const opf = (metadata: string, manifest = '', rest = '') =>
  `<?xml version="1.0"?><package xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
   <metadata>${metadata}</metadata><manifest>${manifest}</manifest>${rest}</package>`;
const epub = (files: Record<string, string | Buffer>) =>
  Buffer.from(
    zipSync(
      Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : v])),
    ),
  );
const book = (package_: string, files: Record<string, string | Buffer> = {}) =>
  epub({ 'META-INF/container.xml': container('OPS/content.opf'), 'OPS/content.opf': package_, ...files });

function open(file: Buffer) {
  const read = { bytes: 0 };
  const result = readEpub(async (start, end) => {
    const part = file.subarray(start, end);
    read.bytes += part.length;
    return part;
  }, file.length);
  return Object.assign(result, { read });
}
const dataOf = async (metadata: string) => (await open(book(opf(metadata)))).data;

describe('reading an EPUB', () => {
  it('takes the data and the cover', async () => {
    const file = book(
      opf(
        `<dc:title>Rebelión en la granja</dc:title>
         <dc:creator opf:role="aut">Orwell, George</dc:creator><dc:creator opf:role="trl">Ana Gil</dc:creator>
         <dc:language>es-ES</dc:language><dc:publisher> Debolsillo </dc:publisher>
         <dc:date opf:event="modification">2024-01-01</dc:date><dc:date>2013-05-02</dc:date>
         <dc:identifier>urn:uuid:1</dc:identifier><dc:identifier>urn:isbn:978-84-376-0494-7</dc:identifier>
         <meta name="calibre:series" content="Clásicos"/><meta name="calibre:series_index" content="2.0"/>
         <meta name="cover" content="img1"/>`,
        '<item id="img1" href="../Images/la%20portada.jpg" media-type="image/jpeg"/>',
      ),
      { 'Images/la portada.jpg': JPEG },
    );
    const { data, cover } = await open(file);
    expect(data).toEqual({
      title: 'Rebelión en la granja',
      subtitle: null,
      authors: ['George Orwell'],
      series: 'Clásicos',
      seriesIndex: 2,
      language: 'es',
      publisher: 'Debolsillo',
      publishedYear: 2013,
      isbn13: '9788437604947',
    });
    expect(cover).toEqual(JPEG);
  });

  it('reads little of a large file', async () => {
    const noise = Buffer.alloc(2_000_000);
    for (let i = 0, x = 1; i < noise.length; i++) noise[i] = (x = (x * 48271) % 2147483647) & 255;
    const file = book(opf('<dc:title>Uno</dc:title>'), { 'OPS/text.xhtml': noise });
    expect(file.length).toBeGreaterThan(1_500_000);
    const reading = open(file);
    await reading;
    expect(reading.read.bytes).toBeLessThan(80_000);
  });

  it('understands EPUB 3 data', async () => {
    const data = await dataOf(
      `<dc:title id="s">Una fábula</dc:title><meta refines="#s" property="title-type">subtitle</meta>
       <dc:title id="t">Rebelión</dc:title><meta refines="#t" property="title-type">main</meta>
       <dc:creator id="a">García Márquez, Gabriel José</dc:creator>
       <meta refines="#a" property="file-as">García Márquez, Gabriel José</meta>
       <dc:creator id="b">Ana Gil</dc:creator><meta refines="#b" property="role">edt</meta>
       <meta id="c" property="belongs-to-collection">Obras</meta>
       <meta refines="#c" property="group-position">3</meta>
       <dc:language>spa</dc:language><dc:date>0101-01-01T00:00:00+00:00</dc:date>`,
    );
    expect(data).toMatchObject({
      title: 'Rebelión',
      subtitle: 'Una fábula',
      authors: ['Gabriel José García Márquez'],
      series: 'Obras',
      seriesIndex: 3,
      language: 'es',
      publishedYear: null,
    });
  });

  it('finds the cover by its mark, its name or its page, and only takes pictures', async () => {
    const cover = async (manifest: string, files: Record<string, string | Buffer>, rest = '') =>
      (await open(book(opf('', manifest, rest), files))).cover;
    const image = (id: string, href: string, more = '') =>
      `<item id="${id}" href="${href}" media-type="image/jpeg" ${more}/>`;
    const other = Buffer.concat([JPEG, Buffer.from('other')]);
    expect(
      await cover(image('cover-old', 'a.jpg') + image('x', 'b.jpg', 'properties="cover-image"'), {
        'OPS/a.jpg': other,
        'OPS/b.jpg': JPEG,
      }),
    ).toEqual(JPEG);
    expect(await cover(image('i1', 'Portada.JPG'), { 'OPS/portada.jpg': JPEG })).toEqual(JPEG);
    const guide = '<guide><reference type="cover" href="text/c.xhtml"/></guide>';
    const page = '<html><body><svg><image xlink:href="../img/1.jpg"/></svg></body></html>';
    expect(await cover('', { 'OPS/text/c.xhtml': page, 'OPS/img/1.jpg': JPEG }, guide)).toEqual(JPEG);
    expect(await cover(image('cover', 'a.jpg'), { 'OPS/a.jpg': '<svg/>' })).toBeNull();
    expect(await cover(image('cover', 'missing.jpg'), {})).toBeNull();
  });

  it('does not expand entities, and a small mistake does not spoil the rest', async () => {
    const xml = `<!DOCTYPE p [<!ENTITY a "aaaaaaaaaa"><!ENTITY b SYSTEM "file:///etc/passwd">]>
      <package><metadata><dc:title>&a;&b; & uno</dc:title><dc:language>es</dc:language></metadata></package>`;
    const { data } = await open(book(xml));
    expect(data.title).not.toContain('aaaa');
    expect(data.title).not.toContain('root');
    expect(data.language).toBe('es');
  });

  it('gives up on files that are not what they say', async () => {
    const good = book(opf('<dc:title>Uno</dc:title>'));
    const broken = Buffer.from(good);
    broken.writeUInt32LE(0xffffff0, broken.length - 6);
    const cases: Record<string, Buffer> = {
      empty: Buffer.alloc(0),
      text: Buffer.from('this is not a zip'),
      truncated: good.subarray(0, good.length - 60),
      'wrong index': broken,
      'no package': epub({ mimetype: 'application/epub+zip' }),
      bomb: book(' '.repeat(6 * 1024 * 1024)),
    };
    for (const [name, file] of Object.entries(cases))
      await expect(open(file), name).rejects.toThrow(BadFileError);
  });
});

describe('a book out of its files', () => {
  const inside = (d: Partial<FileData>): FileData => ({
    ...{ title: null, subtitle: null, authors: [], series: null, seriesIndex: null, language: null },
    ...{ publisher: null, publishedYear: null, isbn13: null, ...d },
  });
  const file = (name: string, data: Partial<FileData> | null = null, more = {}) => ({
    ...{ name, kind: 'ebook' as const, absentSince: null, coverAssetId: null, readerCoverId: null },
    ...{ data: data && inside(data), ...more },
  });
  const from = (name: string, data: Partial<FileData>) => {
    const { title, authors } = describeBook([file(name, data)]);
    return [title, ...authors];
  };

  it('prefers the name, completed with what is inside', () => {
    expect(from('Ana Gil - Isla: Un mundo mejor.epub', { title: 'ISLA', authors: ['A. Gil'] })).toEqual([
      'Isla: Un mundo mejor',
      'Ana Gil',
    ]);
    expect(from('Dickens - Casa.epub', { authors: ['Ana Gil', 'Charles Dickens'] })).toEqual([
      'Casa',
      'Charles Dickens',
    ]);
    expect(from('Platón - Diálogos.epub', { authors: ['Platón', 'Ana Gil'] })).toEqual([
      'Diálogos',
      'Platón',
    ]);
    expect(
      from('García Márquez, Gabriel José - Cien años.epub', { authors: ['Gabriel José García Márquez'] }),
    ).toEqual(['Cien años', 'Gabriel José García Márquez']);
    expect(from('ebook_1234.epub', { title: 'Casa', authors: ['Ana Gil'] })).toEqual(['Casa', 'Ana Gil']);
    expect(from('Así era Lev Tolstói (III).epub', { title: 'Asi era Lev Tolstoi III' })).toEqual([
      'Así era Lev Tolstói (III)',
    ]);
  });

  it('does not believe a language that the ISBN or the title contradicts', () => {
    const language = (name: string, data: Partial<FileData>) => describeBook([file(name, data)]).language;
    expect(language('Ana Gil - Crimen y castigo.epub', { language: 'en' })).toBeNull();
    expect(language('Ana Gil - Tragedias.epub', { language: 'ar', isbn13: '9788424999353' })).toBeNull();
    expect(language('Ana Gil - Tragèdies.epub', { language: 'ca', isbn13: '9788424999353' })).toBe('ca');
    expect(language('Ana Gil - The Tempest.epub', { language: 'en', isbn13: '9780141439518' })).toBe('en');
  });

  it('joins what each format knows, first the files that are there', () => {
    const book = describeBook([
      file('Ana Gil - Uno.pdf', null, { kind: 'pdf', coverAssetId: 'pdf' }),
      file('Ana Gil - Uno.epub', { language: 'es' }, { coverAssetId: 'epub' }),
      file('Ana Gil - Uno (2).epub', { language: 'en', publisher: 'RBA' }, { absentSince: 'x' }),
    ]);
    expect(book).toMatchObject({ title: 'Uno', language: 'es', publisher: 'RBA', coverAssetId: 'epub' });
  });
});
