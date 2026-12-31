/**
 * "Also on paper": which books of the library an ebook also is. Calculated each time, never stored. The app
 * for Android does the same offline (core/Paper.kt); both are checked with fixtures/paper-match.json.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { fold } from '../catalog/text.js';
import type { Db } from '../db/client.js';
import { memoByData } from '../db/memo.js';
import { copies, editions, works } from '../db/schema.js';

type Book = { title: string; subtitle: string | null; authors: string[]; isbn13: string | null };
/** An edition, with the data of its work. */
export type PaperBook = Book & { workId: string };

const words = (s: string | null) => fold(s).match(/[\p{L}\p{N}]+/gu) ?? [];
const titleKey = (b: Book) => words(b.title).join(' ');
/** Many files have the subtitle inside the title. */
const fullKey = (b: Book) => [...words(b.title), ...words(b.subtitle)].join(' ');

/** The words of a name in any order, without initials nor what follows in quotes ("Alas «Clarín»"). */
function authorKey(name: string): string {
  const cut = name.search(/[«"(]/);
  const all = words(cut > 0 ? name.slice(0, cut) : name);
  const long = all.filter((w) => w.length > 1);
  return (long.length ? long : all).sort().join(' ');
}

/** The first author of either is an author of the other. */
function sameAuthor(a: Book, b: Book): boolean {
  const [x, y] = [a.authors.map(authorKey), b.authors.map(authorKey)];
  return (!!x[0] && y.includes(x[0])) || (!!y[0] && x.includes(y[0]));
}

/** Two different subtitles tell two books apart (the volumes of a work). */
const sameTitle = (a: Book, b: Book) =>
  fullKey(a) === fullKey(b) || ((!a.subtitle || !b.subtitle) && titleKey(a) === titleKey(b));

/** Finds the works an ebook also is: those with its ISBN first, then those with its title and author. */
export function paperIndex(paper: PaperBook[]): (ebook: Book) => string[] {
  const byIsbn = new Map<string, string[]>();
  const byTitle = new Map<string, PaperBook[]>();
  const add = <T>(map: Map<string, T[]>, key: string, value: T) =>
    void (map.get(key)?.push(value) ?? map.set(key, [value]));
  for (const p of paper) {
    if (p.isbn13) add(byIsbn, p.isbn13, p.workId);
    for (const key of new Set([titleKey(p), fullKey(p)])) if (key) add(byTitle, key, p);
  }
  return (e) => {
    const isbn = (e.isbn13 && byIsbn.get(e.isbn13)) || [];
    const title = [titleKey(e), fullKey(e)]
      .flatMap((key) => byTitle.get(key) ?? [])
      .filter((p) => sameTitle(p, e) && sameAuthor(p, e))
      .map((p) => p.workId);
    return [...new Set([...isbn.sort(), ...title.sort()])];
  };
}

/** Every edition of the works with a copy that is still in the library. */
export function paperBooks(db: Db): PaperBook[] {
  const owned = new Set(
    db
      .selectDistinct({ id: editions.workId })
      .from(copies)
      .innerJoin(editions, eq(copies.editionId, editions.id))
      .where(and(eq(copies.status, 'active'), isNull(copies.deletedAt)))
      .all()
      .map((r) => r.id),
  );
  return db
    .select({
      workId: works.id,
      title: works.title,
      subtitle: works.subtitle,
      authors: works.authors,
      isbn13: editions.isbn13,
    })
    .from(editions)
    .innerJoin(works, eq(editions.workId, works.id))
    .where(and(isNull(editions.deletedAt), isNull(works.deletedAt)))
    .all()
    .filter((b) => owned.has(b.workId));
}

/** The index of the whole library, built again only after a change. */
export const paperOf = (db: Db) => memoByData(db, () => paperIndex(paperBooks(db)));
