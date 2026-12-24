import { eq } from 'drizzle-orm';
import {
  normalizeIsbn,
  type CoverSearchParams,
  type CoverSearchResult,
  type Lang,
  type LookupResult,
  type MetadataProposal,
  type MetadataSearchResult,
} from '@openlibrary/contracts';
import type { Db } from '../db/client.js';
import { lookupCache } from '../db/schema.js';
import { badRequest } from '../errors.js';
import type { Clock } from '../auth/service.js';
import type { CatalogService } from '../catalog/service.js';
import { coversByText, coversOfBook } from './covers.js';
import { mergeProposals, PROVIDERS, type Fetch } from './providers.js';
import { searchCandidates } from './search.js';
import { translateSubjects } from './subjects.js';

const FOUND_TTL_MS = 30 * 24 * 3600_000;
const MISS_TTL_MS = 24 * 3600_000;
/** Covers are looked at, compared and looked at again: kept in memory only for a while. */
const COVERS_TTL_MS = 15 * 60_000;
const COVERS_MAX = 50;

type Cached = { sources: string[]; proposal: MetadataProposal | null };

export class LookupService {
  private readonly covers = new Map<string, { at: number; result: CoverSearchResult }>();

  constructor(
    private readonly db: Db,
    private readonly catalog: CatalogService,
    private readonly fetchImpl: Fetch = fetch,
    private readonly now: Clock = () => new Date(),
  ) {}

  /** The cache keeps the providers' answer as it came; subjects are translated per request (`lang`). */
  async byIsbn(raw: string, opts: { refresh?: boolean; lang?: Lang } = {}): Promise<LookupResult> {
    const r = await this.fetchByIsbn(raw, opts.refresh ?? false);
    const p = r.proposal;
    return p && opts.lang
      ? { ...r, proposal: { ...p, subjects: translateSubjects(p.subjects, opts.lang) } }
      : r;
  }

  private async fetchByIsbn(raw: string, refresh: boolean): Promise<LookupResult> {
    const n = normalizeIsbn(raw);
    if (!n.ok) throw badRequest(`isbn.${n.reason}`);
    const existing = this.catalog.findByIsbn(n.isbn13);
    const base = { isbn13: n.isbn13, isbn10: n.isbn10, existing };

    const cached = this.db.select().from(lookupCache).where(eq(lookupCache.isbn13, n.isbn13)).get();
    if (cached && !refresh) {
      const p = cached.payload as Cached;
      const age = this.now().getTime() - new Date(cached.fetchedAt).getTime();
      if (age < (p.proposal ? FOUND_TTL_MS : MISS_TTL_MS)) {
        return { ...base, found: !!p.proposal, sources: p.sources, proposal: p.proposal, errors: [] };
      }
    }

    const settled = await Promise.allSettled(PROVIDERS.map((p) => p.run(this.fetchImpl, n.isbn13)));
    const found: { name: string; p: MetadataProposal }[] = [];
    const errors: string[] = [];
    settled.forEach((r, i) => {
      const name = PROVIDERS[i]!.name;
      if (r.status === 'fulfilled') {
        if (r.value) found.push({ name, p: r.value });
      } else errors.push(`${name}: ${r.reason instanceof Error ? r.reason.message : 'error'}`);
    });
    const proposal = mergeProposals(found.map((f) => f.p));
    const sources = found.map((f) => f.name);

    // Only cache when every provider answered (a network failure is not a "not found").
    if (!errors.length) {
      const payload: Cached = { sources, proposal };
      const fetchedAt = this.now().toISOString();
      this.db
        .insert(lookupCache)
        .values({ isbn13: n.isbn13, payload, fetchedAt })
        .onConflictDoUpdate({ target: lookupCache.isbn13, set: { payload, fetchedAt } })
        .run();
    }
    return { ...base, found: !!proposal, sources, proposal, errors };
  }

  /** Identifies a cover by text: returns several candidates for the user to choose from. */
  async search(raw: { title?: string; author?: string }): Promise<MetadataSearchResult> {
    const title = raw.title?.trim() || null;
    const author = raw.author?.trim() || null;
    if (!title && !author) throw badRequest('errors.lookupQueryRequired');
    if ((title?.length ?? 0) > 200 || (author?.length ?? 0) > 200) {
      throw badRequest('errors.lookupQueryTooLong');
    }

    const result = await searchCandidates(this.fetchImpl, { title, author });
    return {
      query: { title, author },
      candidates: result.candidates.map((candidate) => ({
        ...candidate,
        owned: candidate.isbn13 ? this.catalog.findByIsbn(candidate.isbn13) != null : false,
      })),
      sources: result.sources,
      errors: result.errors,
    };
  }

  /** Other covers for a book, or for what the user typed (`q`). Nothing is stored. */
  async searchCovers(raw: CoverSearchParams, lang: Lang): Promise<CoverSearchResult> {
    const q = raw.q?.trim() || null;
    const title = raw.title?.trim() || null;
    const language = raw.language?.trim() || null;
    let isbn13: string | null = null;
    if (raw.isbn?.trim()) {
      const n = normalizeIsbn(raw.isbn);
      if (!n.ok) throw badRequest(`isbn.${n.reason}`);
      isbn13 = n.isbn13;
    }
    if (!q && !title && !isbn13) throw badRequest('errors.coverQueryRequired');

    const author = raw.author?.trim() || null;
    const key = JSON.stringify(q ? [q, language ?? lang] : [title, author, isbn13, language]);
    const now = this.now().getTime();
    const cached = this.covers.get(key);
    if (cached && now - cached.at < COVERS_TTL_MS) return cached.result;

    const result = q
      ? await coversByText(this.fetchImpl, q, language ?? lang)
      : await coversOfBook(this.fetchImpl, { title, author, isbn13, language });
    // As with ISBNs, an answer with a provider missing is not worth keeping.
    if (!result.errors.length) {
      this.covers.delete(key);
      this.covers.set(key, { at: now, result });
      if (this.covers.size > COVERS_MAX) this.covers.delete(this.covers.keys().next().value!);
    }
    return result;
  }
}
