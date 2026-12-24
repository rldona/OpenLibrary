/** From files to books: which files are the same book in several formats. No database, no network. */
import type { EbookKind } from '@openlibrary/contracts';
import { fold } from '../catalog/text.js';
import { parseName } from './names.js';

const FORMATS: Record<EbookKind, string[]> = {
  ebook: ['epub', 'mobi', 'azw', 'azw3', 'kfx', 'fb2'],
  pdf: ['pdf', 'djvu'],
  audiobook: ['m4b', 'mp3', 'm4a', 'ogg', 'opus', 'flac'],
  comic: ['cbz', 'cbr'],
};
const KIND_OF = new Map(
  Object.entries(FORMATS).flatMap(([kind, exts]) => exts.map((e) => [e, kind as EbookKind] as const)),
);

/** The format of a file that is a book, or null for any other file. */
export function formatOf(name: string): { format: string; kind: EbookKind; base: string } | null {
  const dot = name.lastIndexOf('.');
  const format = name.slice(dot + 1).toLowerCase();
  const kind = dot > 0 ? KIND_OF.get(format) : undefined;
  return kind ? { format, kind, base: name.slice(0, dot) } : null;
}

export type BookFile = { id: string; name: string; format: string; folderId: string };
export type BookGroup<T> = { title: string; authors: string[]; files: T[] };

const plain = (s: string) => fold(s).match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Same folder, author and title: one book, with one file per format. Two files with the same format stay
 * two books, usually different editions. `known` files go first, so a new file never takes the place of one
 * already in a book.
 */
export function groupFiles<T extends BookFile>(files: T[], known: (id: string) => boolean): BookGroup<T>[] {
  const byKey = new Map<string, BookGroup<T>[]>();
  const order = (f: T) => `${known(f.id) ? 0 : 1}${f.name}\n${f.id}`;
  const sorted = files.map((f) => [order(f), f] as const).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  for (const [, file] of sorted) {
    const { title, authors } = parseName(formatOf(file.name)?.base ?? file.name);
    // The author's words in any order: "Orwell, George" and "George Orwell".
    const author = plain(authors.join(' ')).sort().join(' ');
    // A title of symbols alone has no words: compared as it is.
    const key = JSON.stringify([file.folderId, author, plain(title).join(' ') || title]);
    const books = byKey.get(key) ?? [];
    const book = books.find((b) => b.files.every((f) => f.format !== file.format));
    if (book) book.files.push(file);
    else books.push({ title, authors, files: [file] });
    byKey.set(key, books);
  }
  return [...byKey.values()].flat();
}
