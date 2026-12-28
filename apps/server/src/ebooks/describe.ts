/** A book's data out of its files: their names, and what is written inside them. No database, no network. */
import { EBOOK_KINDS, type EbookFields, type EbookKind } from '@openlibrary/contracts';
import { fold } from '../catalog/text.js';
import type { FileData } from './epub.js';
import { formatOf } from './group.js';
import { parseName } from './names.js';

type DescribedFile = {
  name: string;
  kind: EbookKind;
  absentSince: string | null;
  data: FileData | null;
  coverAssetId: string | null;
  readerCoverId: string | null;
};

const words = (s: string): string[] => fold(s).match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * The names of the owner's files are better than the titles inside them, which lose accents, marks and
 * subtitles. The inside is used when the name has no author, so it does not follow "Author - Title", and
 * the title inside adds something.
 */
function titleOf(name: ReturnType<typeof parseName>, data: FileData | undefined): string {
  if (name.authors.length || !data?.title) return name.title;
  const known = new Set(words(name.title));
  return words(data.title).every((w) => known.has(w)) ? name.title : data.title;
}

function authorsOf(name: string[], data: FileData | undefined): string[] {
  const inside = data?.authors ?? [];
  if (!name.length || !inside.length) return name.length ? name : inside;
  // "García Márquez, Gabriel José" looks like two people in a file name.
  const same = (a: string[], b: string[]) =>
    words(a.join(' ')).sort().join() === words(b.join(' ')).sort().join();
  if (name.length > inside.length && same(name, inside)) return inside;
  // A surname alone: "Dickens" is the "Charles Dickens" inside.
  return [
    ...new Set(
      name.map((a) => {
        const own = words(a);
        return (own.length === 1 && inside.find((x) => words(x).includes(own[0]!))) || a;
      }),
    ),
  ];
}

const IBERIAN = new Set(['es', 'ca', 'gl', 'eu', 'ast', 'an', 'pt', 'oc']);

/**
 * Many EPUBs declare whatever language their tool had ("en", even "ar"). An ISBN from Spain (978-84, 979-13)
 * or a title with Spanish words contradicts it: better none than a wrong one.
 */
function languageOf(language: string | null, isbn13: string | null, title: string): string | null {
  if (!language || IBERIAN.has(language)) return language;
  const spanish = /^(97884|97913)/.test(isbn13 ?? '') || words(title).some((w) => /^(el|los|las|y)$/.test(w));
  return spanish ? null : language;
}

export function describe(files: DescribedFile[]): EbookFields {
  const order = (f: DescribedFile) => `${f.absentSince ? 1 : 0}${EBOOK_KINDS.indexOf(f.kind)}${f.name}`;
  const sorted = [...files].sort((a, b) => (order(a) < order(b) ? -1 : 1));
  const main = sorted[0]!;
  const name = parseName(formatOf(main.name)?.base ?? main.name);
  const datas = sorted.flatMap((f) => f.data ?? []);
  const first = <K extends keyof FileData>(key: K) => datas.find((d) => d[key] !== null)?.[key] ?? null;
  const inSeries = datas.find((d) => d.series);
  const title = titleOf(name, datas[0]);
  const isbn13 = first('isbn13');
  return {
    title,
    authors: authorsOf(
      name.authors,
      datas.find((d) => d.authors.length),
    ),
    subtitle: first('subtitle'),
    series: inSeries?.series ?? null,
    seriesIndex: inSeries?.seriesIndex ?? null,
    language: languageOf(first('language'), isbn13, title),
    publisher: first('publisher'),
    publishedYear: first('publishedYear'),
    isbn13,
    // The one chosen in OpenReader, whichever file it is of, before the ones inside.
    coverAssetId:
      sorted.find((f) => f.readerCoverId)?.readerCoverId ??
      sorted.find((f) => f.coverAssetId)?.coverAssetId ??
      null,
  };
}
