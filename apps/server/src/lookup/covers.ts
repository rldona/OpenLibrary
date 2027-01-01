/**
 * Other covers for a book: every edition of the work on Open Library, Google Books volumes and the ebook on
 * Apple Books. They are PROPOSALS: nothing is stored until the user picks one (`POST /assets/fetch`).
 *
 * The owner's books are printed, so the covers of the very same ISBN come first, then those with the same
 * title in the book's language, the providers taking turns: Open Library can have dozens of editions of a
 * novel and would bury the rest. Apple only sells ebooks: its covers are the largest, but may not be the one
 * on the shelf.
 */
import { normalizeIsbn, type CoverCandidate } from '@openlibrary/contracts';
import { clean, getJson, getText, LANG3, openLibrary, yearOf, type Fetch } from './providers.js';
import { googleBooksSearch, normalizeText, sameToken, titleSimilarity } from './search.js';

export type CoverQuery = {
  title: string | null;
  author: string | null;
  isbn13: string | null;
  language: string | null;
};
export type CoverSearch = { candidates: CoverCandidate[]; sources: string[]; errors: string[] };

const OPEN_LIBRARY = 'Open Library';
const GOOGLE = 'Google Books';
const APPLE = 'Apple Books';

const MAX_CANDIDATES = 60;
/** ISBNs asked to Google in one request (they go in the URL). */
const MAX_GOOGLE_ISBNS = 30;
/** Below this share of the title's words it is another book by the same author. */
const MIN_TITLE_MATCH = 0.6;

/** A cover with what is needed to decide whether it is the same book. */
type Found = CoverCandidate & { authors: string[] };
type Edition = Omit<Found, 'url' | 'previewUrl'> & { coverId: number | null };

// ---------- Image addresses ----------
const openLibraryCover = (id: number) => ({
  url: `https://covers.openlibrary.org/b/id/${id}-L.jpg`,
  previewUrl: `https://covers.openlibrary.org/b/id/${id}-M.jpg`,
});

/**
 * Google's `zoom=1` alone is a 128 px thumbnail; with `fife` it is as large as the size asked for, when Google
 * has it. The preview uses `fife` too because the two are sometimes different pictures (the cover and a scan
 * of the title page): what is shown must be what is stored.
 */
const googleCover = (volumeId: string) => {
  const base = `https://books.google.com/books/content?id=${encodeURIComponent(volumeId)}&printsec=frontcover&img=1&zoom=1`;
  return { url: `${base}&fife=w800-h1200`, previewUrl: `${base}&fife=w240-h360` };
};

const googleVolumeId = (imageUrl: unknown) => {
  const url = clean(imageUrl);
  return url && URL.canParse(url) ? new URL(url).searchParams.get('id') : null;
};

// ---------- Providers ----------
const isbn13Of = (raw: unknown): string | null => {
  const n = typeof raw === 'string' ? normalizeIsbn(raw) : { ok: false as const };
  return n.ok ? n.isbn13 : null;
};
const listOf = (raw: unknown): unknown[] => (Array.isArray(raw) ? raw : []);
const languageOf = (raw: unknown) => {
  const code = clean(raw);
  return code ? (LANG3[code] ?? code.slice(0, 2)) : null;
};
const coverIdOf = (raw: unknown) => (typeof raw === 'number' && raw > 0 ? raw : null);

/** Punctuation means something in their search syntaxes, and covers are full of "¿", ":" and "?". */
const plainText = (text: string) =>
  text
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase();

/** The title without what follows a colon, a full stop or a bracket: catalogs rarely agree on the rest. */
export function mainTitle(title: string): string {
  const main = title.split(/[:.;]\s|\s[([–—-]\s?/u)[0]!.trim();
  return main.length >= 4 ? main : title.trim();
}

/** The edition with this ISBN on Open Library, whether or not it has a cover. */
async function openLibraryByIsbn(fetchImpl: Fetch, isbn13: string): Promise<Found | null> {
  const p = await openLibrary(fetchImpl, isbn13);
  if (!p?.title) return null;
  return {
    url: p.coverUrl ?? '',
    previewUrl: p.coverUrl?.replace(/-L\.jpg$/, '-M.jpg') ?? '',
    source: OPEN_LIBRARY,
    title: p.title,
    authors: p.authors,
    publisher: p.publisher,
    publishedYear: p.publishedYear,
    language: p.language,
    isbn13,
    ebook: false,
  };
}

/**
 * Works that match a text, and every edition of the first one that `accepts` says is the book: that is where
 * the alternative covers are (a popular novel has dozens).
 */
async function openLibraryWorks(
  fetchImpl: Fetch,
  text: string,
  accepts: (work: { title: string; authors: string[] }) => boolean,
): Promise<{ works: Edition[]; editions: Edition[] }> {
  const params = new URLSearchParams({
    q: plainText(text),
    limit: '10',
    fields: 'key,title,author_name,first_publish_year,publisher,language,cover_i,edition_count',
  });
  const data = (await getJson(fetchImpl, `https://openlibrary.org/search.json?${params.toString()}`)) as {
    docs?: Record<string, unknown>[];
  };
  const found = (data.docs ?? []).flatMap((d) => {
    const title = clean(d.title);
    if (!title) return [];
    const single = d.edition_count === 1;
    const work: Edition = {
      source: OPEN_LIBRARY,
      title,
      authors: listOf(d.author_name)
        .map(clean)
        .filter((x) => x !== null),
      // A work mixes the data of all its editions: only with a single one is it that edition's.
      publisher: single ? clean(listOf(d.publisher)[0]) : null,
      publishedYear: single ? yearOf(String(d.first_publish_year)) : null,
      language: single ? languageOf(listOf(d.language)[0]) : null,
      isbn13: null,
      ebook: false,
      coverId: coverIdOf(d.cover_i),
    };
    return [{ key: clean(d.key), many: !single, work }];
  });
  const works = found.map((f) => f.work);
  const best = found.find((f) => f.many && accepts(f.work));
  if (!best?.key || !/^\/works\/OL\d+W$/.test(best.key)) return { works, editions: [] };

  // The works' own covers are still useful if the list of editions does not arrive.
  const list = (await getJson(fetchImpl, `https://openlibrary.org${best.key}/editions.json?limit=300`).catch(
    () => ({}),
  )) as { entries?: Record<string, unknown>[] };
  const editions = (list.entries ?? []).map((e): Edition => ({
    source: OPEN_LIBRARY,
    title: clean(e.title) ?? best.work.title,
    authors: best.work.authors,
    publisher: clean(listOf(e.publishers)[0]),
    publishedYear: yearOf(e.publish_date),
    language: languageOf(
      clean((listOf(e.languages)[0] as { key?: unknown } | undefined)?.key)?.replace('/languages/', ''),
    ),
    isbn13: isbn13Of(listOf(e.isbn_13)[0]) ?? isbn13Of(listOf(e.isbn_10)[0]),
    ebook: false,
    coverId:
      listOf(e.covers)
        .map(coverIdOf)
        .find((id) => id !== null) ?? null,
  }));
  return { works, editions };
}

const withCover = (editions: Edition[]): Found[] =>
  editions.flatMap(({ coverId, ...e }) => (coverId === null ? [] : [{ ...e, ...openLibraryCover(coverId) }]));

/**
 * Which of these ISBNs have a cover on Google Books (its Dynamic Links API: one request, no key). Asking for
 * the image by ISBN instead would answer with a grey placeholder when there is none.
 */
async function googleByIsbn(fetchImpl: Fetch, isbns: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!isbns.length) return out;
  const params = new URLSearchParams({
    jscmd: 'viewapi',
    bibkeys: isbns.map((i) => `ISBN:${i}`).join(','),
  });
  // Not JSON but a script: `var _GBSBookInfo = {…};`
  const script = await getText(fetchImpl, `https://books.google.com/books?${params.toString()}`);
  const body = script.slice(script.indexOf('{'), script.lastIndexOf('}') + 1);
  const info = JSON.parse(body || '{}') as Record<string, { thumbnail_url?: unknown }>;
  for (const isbn of isbns) {
    const id = googleVolumeId(info[`ISBN:${isbn}`]?.thumbnail_url);
    if (id) out.set(isbn, id);
  }
  return out;
}

async function googleByText(fetchImpl: Fetch, title: string, author: string | null): Promise<Found[]> {
  const volumes = await googleBooksSearch(fetchImpl, { title, author });
  return volumes.flatMap((v) => {
    const id = googleVolumeId(v.coverUrl);
    if (!id) return [];
    return [
      {
        ...googleCover(id),
        source: GOOGLE,
        title: v.title,
        authors: v.authors,
        publisher: v.publisher,
        publishedYear: v.publishedYear,
        language: v.language,
        isbn13: v.isbn13,
        ebook: false,
      },
    ];
  });
}

/** Apple sells by country: the store where the book's language is read, and always the owner's. */
const OWN_STORE = 'es';
const APPLE_STORES: Record<string, string> = {
  es: 'es',
  ca: 'es',
  en: 'us',
  fr: 'fr',
  it: 'it',
  pt: 'pt',
  de: 'de',
};

async function appleBooks(fetchImpl: Fetch, text: string, language: string | null): Promise<Found[]> {
  const stores = [...new Set([APPLE_STORES[language ?? ''] ?? OWN_STORE, OWN_STORE])];
  const answers = await Promise.allSettled(stores.map((store) => appleStore(fetchImpl, text, store)));
  const found = answers.flatMap((a) => (a.status === 'fulfilled' ? [a.value] : []));
  // One store is enough to say Apple answered.
  if (!found.length) throw (answers[0] as PromiseRejectedResult).reason;
  // The same picture in both stores is dropped in `finish`.
  return found.flat();
}

async function appleStore(fetchImpl: Fetch, text: string, country: string): Promise<Found[]> {
  const params = new URLSearchParams({
    term: text,
    country,
    media: 'ebook',
    limit: '15',
  });
  const data = (await getJson(fetchImpl, `https://itunes.apple.com/search?${params.toString()}`)) as {
    results?: Record<string, unknown>[];
  };
  return (data.results ?? []).flatMap((r) => {
    const title = clean(r.trackName);
    const art = clean(r.artworkUrl100);
    if (!title || !art?.includes('100x100bb')) return [];
    const author = clean(r.artistName);
    return [
      {
        url: art.replace('100x100bb', '1200x1200bb'),
        previewUrl: art.replace('100x100bb', '400x400bb'),
        source: APPLE,
        title,
        authors: author ? [author] : [],
        publisher: null,
        publishedYear: yearOf(r.releaseDate),
        language: null,
        isbn13: null,
        ebook: true,
      },
    ];
  });
}

// ---------- Is it this book? ----------
/**
 * At least half of the author's names: "García Márquez, Gabriel" and "G. García Márquez" are the same. Names
 * in another script (Open Library has "村上春樹" for Murakami) cannot be compared: the provider's search, which
 * had the author in it, is trusted.
 */
function sameAuthor(authors: string[], wanted: string | null): boolean {
  if (!wanted || !authors.some((a) => /\p{Script=Latin}/u.test(a))) return true;
  const have = normalizeText(authors.join(' ')).split(' ');
  const names = normalizeText(wanted)
    .split(' ')
    .filter((n) => n.length > 2);
  if (!names.length) return true;
  return names.filter((n) => have.some((h) => sameToken(h, n))).length / names.length >= 0.5;
}

/** One from each list, then the second of each one… */
function takeTurns<T>(lists: T[][]): T[] {
  const rounds = Math.max(0, ...lists.map((l) => l.length));
  return Array.from({ length: rounds }, (_, i) => lists.flatMap((l) => l.slice(i, i + 1))).flat();
}

/**
 * The same ISBN first, then the same title, then those that contain it, then the rest (translations among
 * them). Inside each group the providers take turns, each one with its best first.
 */
function rank(found: Found[], query: CoverQuery): Found[] {
  const whole = normalizeText(query.title ?? '');
  const main = normalizeText(mainTitle(query.title ?? ''));
  const scored = found.map((f) => {
    const title = Math.max(titleSimilarity(f.title, main), titleSimilarity(mainTitle(f.title), main));
    // Apple does not say the language.
    const foreign = !!query.language && !!f.language && f.language !== query.language;
    const sameIsbn = !!query.isbn13 && f.isbn13 === query.isbn13;
    return {
      f,
      group: sameIsbn ? 0 : foreign || title < 1 ? 3 : title < 2 ? 2 : 1,
      score: title * 10 + titleSimilarity(f.title, whole) * 5 - (foreign ? 3 : 0),
    };
  });
  return [0, 1, 2, 3].flatMap((group) => {
    // Sorting is stable: ties keep the providers' order.
    const inGroup = scored.filter((x) => x.group === group).sort((a, b) => b.score - a.score);
    const sources = [...new Set(inGroup.map((x) => x.f.source))];
    return takeTurns(sources.map((s) => inGroup.filter((x) => x.f.source === s).map((x) => x.f)));
  });
}

function finish(found: Found[]): CoverCandidate[] {
  const seen = new Set<string>();
  return found
    .filter((f) => f.url && !seen.has(f.url) && seen.add(f.url))
    .slice(0, MAX_CANDIDATES)
    .map((f) => ({
      url: f.url,
      previewUrl: f.previewUrl,
      source: f.source,
      title: f.title,
      publisher: f.publisher,
      publishedYear: f.publishedYear,
      language: f.language,
      isbn13: f.isbn13,
      ebook: f.ebook,
    }));
}

/** Runs the providers without letting one that fails stop the others, and remembers how each one did. */
class Providers {
  private readonly answered = new Set<string>();
  private readonly failed = new Map<string, string>();

  async ask<T>(name: string, run: Promise<T>, otherwise: T): Promise<T> {
    try {
      const r = await run;
      this.answered.add(name);
      return r;
    } catch (e) {
      this.failed.set(name, e instanceof Error ? e.message : 'error');
      return otherwise;
    }
  }

  get report() {
    return {
      sources: [...this.answered],
      errors: [...this.failed].map(([n, m]) => `${n}: ${m}`),
    };
  }
}

/** Covers of a book of the library, from its own data. */
export async function coversOfBook(fetchImpl: Fetch, query: CoverQuery): Promise<CoverSearch> {
  const providers = new Providers();
  const ownRun = query.isbn13
    ? providers.ask(OPEN_LIBRARY, openLibraryByIsbn(fetchImpl, query.isbn13), null)
    : Promise.resolve(null);
  let wanted = query;
  if (!query.title) {
    // Only an ISBN (typed by hand): what Open Library says about it is what to look for.
    const known = await ownRun;
    wanted = { ...query, title: known?.title ?? null, author: known?.authors[0] ?? null };
  }

  const title = wanted.title ? mainTitle(wanted.title) : null;
  const text = [title, wanted.author].filter(Boolean).join(' ');
  const isBook = (f: { title: string; authors: string[] }) =>
    sameAuthor(f.authors, wanted.author) &&
    titleSimilarity(f.title, normalizeText(title ?? '')) >= MIN_TITLE_MATCH;

  const [works, google, apple] = title
    ? await Promise.all([
        providers.ask(
          OPEN_LIBRARY,
          openLibraryWorks(fetchImpl, text, (w) => sameAuthor(w.authors, wanted.author)),
          { works: [], editions: [] },
        ),
        providers.ask(GOOGLE, googleByText(fetchImpl, title, wanted.author), []),
        providers.ask(APPLE, appleBooks(fetchImpl, text, wanted.language), []),
      ])
    : [{ works: [], editions: [] }, [], []];
  const own = await ownRun;

  // Google has large covers of many editions Open Library only knows by their ISBN.
  const editions = works.editions.filter(
    (e) => e.isbn13 && (!wanted.language || !e.language || e.language === wanted.language),
  );
  const isbns = [...new Set([query.isbn13, ...editions.map((e) => e.isbn13)])].filter((i) => i !== null);
  const volumes = await providers.ask(
    GOOGLE,
    googleByIsbn(fetchImpl, isbns.slice(0, MAX_GOOGLE_ISBNS)),
    new Map<string, string>(),
  );
  const byIsbn = [...volumes].flatMap(([isbn13, id]): Found[] => {
    const edition = isbn13 === query.isbn13 && own ? own : editions.find((e) => e.isbn13 === isbn13);
    const base = {
      title: edition?.title ?? wanted.title ?? isbn13,
      authors: edition?.authors ?? [],
      publisher: edition?.publisher ?? null,
      publishedYear: edition?.publishedYear ?? null,
      language: edition?.language ?? null,
    };
    return [{ ...base, ...googleCover(id), source: GOOGLE, isbn13, ebook: false }];
  });

  const candidates = [
    ...byIsbn,
    ...(own ? [own] : []),
    ...google.filter(isBook),
    ...apple.filter(isBook),
    ...withCover(works.editions),
    ...withCover(works.works).filter(isBook),
  ];
  return { candidates: finish(rank(candidates, wanted)), ...providers.report };
}

/** Covers for whatever the user typed: an ISBN, or words nobody second-guesses (no filter by title). */
export async function coversByText(
  fetchImpl: Fetch,
  text: string,
  language: string | null,
): Promise<CoverSearch> {
  const isbn13 = isbn13Of(text);
  if (isbn13) return coversOfBook(fetchImpl, { title: null, author: null, isbn13, language });

  const providers = new Providers();
  const [works, google, apple] = await Promise.all([
    providers.ask(
      OPEN_LIBRARY,
      openLibraryWorks(fetchImpl, text, () => true),
      { works: [], editions: [] },
    ),
    providers.ask(GOOGLE, googleByText(fetchImpl, text, null), []),
    providers.ask(APPLE, appleBooks(fetchImpl, text, language), []),
  ]);
  // Taking turns, so the best of each provider is at the top; the other editions of the first work go last.
  const turns = takeTurns([apple, google, withCover(works.works)]);
  return { candidates: finish([...turns, ...withCover(works.editions)]), ...providers.report };
}
