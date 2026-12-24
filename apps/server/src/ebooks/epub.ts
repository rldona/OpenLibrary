/**
 * What an EPUB says about itself, and its cover, without downloading it whole. An EPUB is a zip with its
 * index at the end: `read` fetches pieces of the file, and four small ones are usually enough.
 *
 * The files are not trusted: every size is limited, and the XML parser does not expand entities or load
 * anything (saxes skips the DTD).
 */
import { constants, inflateRawSync } from 'node:zlib';
import { SaxesParser } from 'saxes';
import { normalizeIsbn } from '@openlibrary/contracts';
import { parseAuthors } from './names.js';

/** Bytes from `start` up to, not including, `end`. */
export type ReadRange = (start: number, end: number) => Promise<Buffer>;

export type FileData = {
  title: string | null;
  subtitle: string | null;
  authors: string[];
  series: string | null;
  seriesIndex: number | null;
  language: string | null;
  publisher: string | null;
  publishedYear: number | null;
  isbn13: string | null;
};

/** The file cannot be read: broken, protected or not what its name says. Trying again is useless. */
export class BadFileError extends Error {}

const MAX_INDEX = 8 * 1024 * 1024;
const MAX_XML = 4 * 1024 * 1024;
const MAX_COVER = 15 * 1024 * 1024;
/** The end record is 22 bytes plus a comment of up to 64 KB. */
const TAIL = 65_557;

type Entry = { method: number; packed: number; at: number };

class RemoteZip {
  private readonly entries = new Map<string, Entry>();

  private constructor(
    private readonly read: ReadRange,
    private readonly size: number,
  ) {}

  static async open(read: ReadRange, size: number): Promise<RemoteZip> {
    const zip = new RemoteZip(read, size);
    const tailAt = Math.max(0, size - TAIL);
    const tail = await read(tailAt, size);
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (end < 0 || end + 22 > tail.length) throw new BadFileError('not a zip');
    const length = tail.readUInt32LE(end + 12);
    const at = tail.readUInt32LE(end + 16);
    if (length > MAX_INDEX || at + length > size) throw new BadFileError('bad zip index');
    const index = at >= tailAt ? tail.subarray(at - tailAt) : await read(at, at + length);
    for (let p = 0; p + 46 <= Math.min(length, index.length) && index.readUInt32LE(p) === 0x02014b50;) {
      const name = index.readUInt16LE(p + 28);
      zip.entries.set(index.toString('utf8', p + 46, p + 46 + name), {
        method: index.readUInt16LE(p + 10),
        packed: index.readUInt32LE(p + 20),
        at: index.readUInt32LE(p + 42),
      });
      p += 46 + name + index.readUInt16LE(p + 30) + index.readUInt16LE(p + 32);
    }
    return zip;
  }

  private find(name: string): Entry | undefined {
    const exact = this.entries.get(name);
    if (exact) return exact;
    const lower = name.toLowerCase();
    return [...this.entries].find(([n]) => n.toLowerCase() === lower)?.[1];
  }

  /** The content of a file, or null if it is not there. */
  async file(name: string, max: number): Promise<Buffer | null> {
    const e = this.find(name);
    if (!e) return null;
    if (e.packed > max) throw new BadFileError('entry too large');
    // The local header repeats the name and may carry extra data, whose length is only known there.
    let buf = await this.read(e.at, Math.min(this.size, e.at + 30 + 1024 + e.packed));
    if (buf.length < 30 || buf.readUInt32LE(0) !== 0x04034b50) throw new BadFileError('bad zip entry');
    const from = 30 + buf.readUInt16LE(26) + buf.readUInt16LE(28);
    if (from + e.packed > buf.length)
      buf = await this.read(e.at, Math.min(this.size, e.at + from + e.packed));
    const data = buf.subarray(from, from + e.packed);
    if (e.method === 0) return data;
    if (e.method !== 8) throw new BadFileError('unknown compression');
    try {
      return inflateRawSync(data, { maxOutputLength: max, finishFlush: constants.Z_SYNC_FLUSH });
    } catch {
      throw new BadFileError('bad compressed data');
    }
  }
}

type Element = { name: string; attrs: Record<string, string>; text: string };

/** The elements of an XML file in order, without their prefixes ("dc:title" is "title"). */
function elements(xml: Buffer): Element[] {
  const out: Element[] = [];
  const open: Element[] = [];
  const local = (s: string) => s.slice(s.indexOf(':') + 1);
  const parser = new SaxesParser();
  // A small mistake in the file does not spoil the rest.
  parser.on('error', () => undefined);
  parser.on('opentag', (tag) => {
    const attrs = Object.entries(tag.attributes as Record<string, string>);
    const el = {
      name: local(tag.name),
      attrs: Object.fromEntries(attrs.map(([k, v]) => [local(k), v])),
      text: '',
    };
    out.push(el);
    open.push(el);
  });
  parser.on('text', (text) => {
    const el = open.at(-1);
    if (el) el.text += text;
  });
  parser.on('closetag', () => void open.pop());
  const utf16 = xml[0] === 0xff && xml[1] === 0xfe;
  // A loose "&" would swallow everything up to the next ";".
  const text = xml.toString(utf16 ? 'utf16le' : 'utf8').replace(/&(?!#?\w{1,32};)/g, '&amp;');
  parser.write(text).close();
  return out;
}

/** `href` as written in a file of the EPUB, as a path from its root. */
function resolvePath(from: string, href: string): string {
  let path = href.replace(/[?#].*$/s, '');
  try {
    path = decodeURIComponent(path);
  } catch {
    // Written with a literal "%".
  }
  const parts = path.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const p of path.split('/')) {
    if (p === '..') parts.pop();
    else if (p && p !== '.') parts.push(p);
  }
  return parts.join('/');
}

const clean = (s: string | undefined, max: number): string | null =>
  s?.normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, max) || null;

/** "es-ES", "spa" and "ES" are "es". */
function languageOf(s: string | null): string | null {
  try {
    const code = s && new Intl.Locale(s.replace('_', '-')).language;
    return code && code !== 'und' && code.length <= 8 ? code : null;
  } catch {
    return null;
  }
}

function yearOf(dates: Element[]): number | null {
  const about = (e: Element) => e.attrs.event?.toLowerCase();
  const date = dates.find((d) => about(d)?.includes('publication')) ?? dates.find((d) => !about(d));
  const year = Number(/\b\d{4}\b/.exec(date?.text ?? '')?.[0]);
  // Calibre writes the year 101 when it does not know it.
  return year >= 1400 && year <= new Date().getFullYear() + 1 ? year : null;
}

/** Usually one person. "García Márquez, Gabriel José" is one too when it is also how the file sorts it. */
function authorsIn(creator: Element, refinedFileAs: string | undefined): string[] {
  const text = clean(creator.text, 200) ?? '';
  const fileAs = clean(creator.attrs['file-as'] ?? refinedFileAs, 200);
  const [surname, name, ...more] = text.split(',').map((s) => s.trim());
  return fileAs === text && surname && name && !more.length && !/[;&]/.test(text)
    ? parseAuthors(`${name} ${surname}`)
    : parseAuthors(text);
}

function dataOf(opf: Element[]): FileData {
  const all = (name: string) => opf.filter((e) => e.name === name && e.text.trim());
  const metas = opf.filter((e) => e.name === 'meta');
  /** EPUB 2: <meta name content>. */
  const named = (name: string) => metas.find((m) => m.attrs.name === name)?.attrs.content;
  /** EPUB 3: <meta property refines="#id">value</meta>. */
  const refined = (e: Element | undefined, property: string) =>
    metas
      .find((m) => !!e?.attrs.id && m.attrs.property === property && m.attrs.refines === `#${e.attrs.id}`)
      ?.text.trim();

  const titles = all('title');
  const main = titles.find((e) => refined(e, 'title-type') === 'main') ?? titles[0];
  const subtitle = titles.find((e) => refined(e, 'title-type') === 'subtitle');
  const creators = all('creator').filter((e) => {
    const role = e.attrs.role ?? refined(e, 'role');
    return !role || role.toLowerCase() === 'aut';
  });
  const collection = metas.find((m) => m.attrs.property === 'belongs-to-collection' && m.text.trim());
  const index = parseFloat(named('calibre:series_index') ?? (refined(collection, 'group-position') || ''));
  const series = clean(named('calibre:series') ?? collection?.text, 200);
  const isbn = all('identifier')
    .map((e) => normalizeIsbn(e.text.replace(/^\s*(urn:)?isbn:?/i, '')))
    .find((r) => r.ok);
  return {
    title: clean(main?.text, 500),
    subtitle: clean(subtitle?.text, 500),
    authors: [...new Set(creators.flatMap((e) => authorsIn(e, refined(e, 'file-as'))))].slice(0, 30),
    series,
    seriesIndex: series && index >= 0 && index <= 100_000 ? index : null,
    language: languageOf(clean(all('language')[0]?.text, 40)),
    publisher: clean(all('publisher')[0]?.text, 200),
    publishedYear: yearOf(all('date')),
    isbn13: isbn?.ok ? isbn.isbn13 : null,
  };
}

/** The pictures a cover can be: anything else (an SVG, a page) is not opened. */
function isPicture(b: Buffer): boolean {
  const head = b.toString('latin1', 0, 12);
  return (
    head.startsWith('\xff\xd8\xff') ||
    head.startsWith('\x89PNG') ||
    head.startsWith('GIF8') ||
    /^RIFF.{4}WEBP/s.test(head)
  );
}

/** Paths where the cover may be, the most reliable first. */
function coverPaths(opf: Element[], opfPath: string): string[] {
  const items = opf.filter((e) => e.name === 'item' && e.attrs.href);
  const image = (e: Element) => /^image\/(?!svg)/.test(e.attrs['media-type'] ?? '');
  const declared = opf.find((e) => e.name === 'meta' && e.attrs.name === 'cover')?.attrs.content;
  const found = [
    ...items.filter((e) => e.attrs.properties?.split(/\s+/).includes('cover-image')),
    ...items.filter((e) => declared && (e.attrs.id === declared || e.attrs.href === declared)),
    ...items.filter((e) => /cover|portada|cubierta/i.test(`${e.attrs.id} ${e.attrs.href}`)),
  ].filter(image);
  const page = opf.find((e) => e.name === 'reference' && e.attrs.type === 'cover')?.attrs.href;
  return [...new Set([...found.map((e) => e.attrs.href!), ...(page ? [page] : [])])].map((h) =>
    resolvePath(opfPath, h),
  );
}

async function coverOf(zip: RemoteZip, paths: string[]): Promise<Buffer | null> {
  for (const path of paths.slice(0, 3)) {
    try {
      const file = await zip.file(path, MAX_COVER);
      if (!file) continue;
      if (isPicture(file)) return file;
      if (!/\.x?html?$/i.test(path)) continue;
      // The cover's page: the picture in it.
      const img = elements(file).find((e) => e.name === 'img' || e.name === 'image')?.attrs;
      const picture = img && (img.src ?? img.href);
      const inside = picture && (await zip.file(resolvePath(path, picture), MAX_COVER));
      if (inside && isPicture(inside)) return inside;
    } catch (e) {
      if (!(e instanceof BadFileError)) throw e;
    }
  }
  return null;
}

/** Fails with `BadFileError` if the file is not an EPUB that can be read. */
export async function readEpub(
  read: ReadRange,
  size: number,
): Promise<{ data: FileData; cover: Buffer | null }> {
  const zip = await RemoteZip.open(read, size);
  const container = await zip.file('META-INF/container.xml', MAX_XML);
  const opfPath = container && elements(container).find((e) => e.name === 'rootfile')?.attrs['full-path'];
  const xml = opfPath && (await zip.file(opfPath, MAX_XML));
  if (!xml) throw new BadFileError('no package file');
  const opf = elements(xml);
  return { data: dataOf(opf), cover: await coverOf(zip, coverPaths(opf, opfPath)) };
}
