import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  normalizeIsbn,
  type LocationDTO,
  type LocationTree,
  type WishDTO,
  type WorkDetail,
} from '@openlibrary/contracts/client';
import { api } from '../api';
import { ON_BOARD } from './places';

export const keys = {
  library: ['library'] as const,
  facets: ['facets'] as const,
  locations: ['locations'] as const,
  work: (id: string) => ['work', id] as const,
  wishlist: ['wishlist'] as const,
  stats: ['stats'] as const,
  ebooks: ['ebooks'] as const,
  /** Apart from `ebooks`, so asking for the list again does not ask for these. */
  ebookSource: ['ebook-source'] as const,
  ebookFolders: ['ebook-folders'] as const,
  lookup: (isbn13: string) => ['lookup', isbn13] as const,
};

export const useLocations = () => useQuery({ queryKey: keys.locations, queryFn: api.locations });
/** The ebooks that are also a work of the library. */
export const useDigital = (workId: string | null) =>
  useQuery({
    queryKey: [...keys.ebooks, 'work', workId],
    queryFn: () => api.ebooks({ work: workId! }),
    enabled: !!workId,
  });
export const useFacets = () => useQuery({ queryKey: keys.facets, queryFn: api.facets });
export const useWishlist = () => useQuery({ queryKey: keys.wishlist, queryFn: api.wishlist });

/** Provider data for an ISBN (the server caches it, so asking again is cheap). */
export const lookupQuery = (isbn13: string) => ({
  queryKey: keys.lookup(isbn13),
  queryFn: () => api.lookup(isbn13),
  staleTime: Infinity,
  retry: false,
});
export const useLookup = (isbn13: string | null | undefined) =>
  useQuery({ ...lookupQuery(isbn13 ?? ''), enabled: !!isbn13 });

/** BR15: the open wish a new book fulfils, by explicit id ("I bought it") or by its ISBN. */
export function matchingWish(
  wishes: WishDTO[] | undefined,
  wishId: string | undefined,
  isbn: string,
): WishDTO | undefined {
  const open = wishes?.filter((w) => w.status === 'open') ?? [];
  if (wishId) return open.find((w) => w.id === wishId);
  const n = normalizeIsbn(isbn);
  return n.ok ? open.find((w) => w.isbn13 === n.isbn13) : undefined;
}

/** Marks a wish as bought, linked to the copy that fulfilled it (the wish is kept as history). */
export const acquireWish = (w: WishDTO, copyId: string) =>
  api.patchWish(w.id, { baseVersion: w.version, fields: { status: 'acquired', acquiredCopyId: copyId } });
export const workQuery = (id: string) => ({ queryKey: keys.work(id), queryFn: () => api.work(id) });
export const useWork = (id: string | null) => useQuery({ ...workQuery(id ?? ''), enabled: !!id });

/** The books on a board: Locations and the page of a book share the answer. */
export const boardQuery = (locationId: string) => ({
  queryKey: [...keys.library, 'board', locationId],
  queryFn: () => api.library({ location: locationId, deep: false, sort: 'author', limit: ON_BOARD }),
});

/**
 * The pages of a long list. Each one is larger than the last: a list of thousands is read, and asked for again
 * after a change, in a few requests.
 */
const FIRST_PAGE = 60;
const LARGEST_PAGE = 180;
type Page = { offset: number; limit: number };
type Paged = { items: unknown[]; total: number };
export const PAGING = {
  initialPageParam: { offset: 0, limit: FIRST_PAGE } as Page,
  getNextPageParam: (last: Paged, pages: Paged[], { limit }: Page): Page | undefined => {
    const offset = pages.reduce((n, p) => n + p.items.length, 0);
    return last.items.length && offset < last.total
      ? { offset, limit: Math.min(LARGEST_PAGE, limit * 2) }
      : undefined;
  },
};

/** After any change in the ebooks: the statistics count them. */
export function invalidateEbooks(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: keys.ebooks });
  void qc.invalidateQueries({ queryKey: keys.stats });
}

/** After any catalog change: refresh the listing, facets and locations (counts). */
export function invalidateCatalog(qc: QueryClient, work?: WorkDetail) {
  if (work) qc.setQueryData(keys.work(work.work.id), work);
  void qc.invalidateQueries({ queryKey: keys.library });
  void qc.invalidateQueries({ queryKey: keys.facets });
  void qc.invalidateQueries({ queryKey: keys.locations });
  void qc.invalidateQueries({ queryKey: keys.wishlist });
  void qc.invalidateQueries({ queryKey: keys.stats });
  // Which ebooks are also on paper depends on the titles, authors, ISBN and copies of the catalog.
  void qc.invalidateQueries({ queryKey: keys.ebooks });
}
export const useInvalidate = () => {
  const qc = useQueryClient();
  return (work?: WorkDetail) => invalidateCatalog(qc, work);
};

/** Locations in depth-first order with their full path (for selects). */
export function flattenLocations(
  tree: LocationTree | undefined,
): (LocationDTO & { path: string[]; depth: number })[] {
  if (!tree) return [];
  const children = new Map<string | null, LocationDTO[]>();
  for (const l of tree.items) children.set(l.parentId, [...(children.get(l.parentId) ?? []), l]);
  const out: (LocationDTO & { path: string[]; depth: number })[] = [];
  const walk = (parent: string | null, path: string[]) => {
    for (const l of children.get(parent) ?? []) {
      const p = [...path, l.name];
      out.push({ ...l, path: p, depth: p.length - 1 });
      walk(l.id, p);
    }
  };
  walk(null, []);
  return out;
}

/** Readable path that omits the root ("Home") when it is the only root: shorter and clearer. */
export function shortPath(path: string[], tree: LocationTree | undefined): string {
  const roots = tree?.items.filter((l) => !l.parentId).length ?? 0;
  const p = roots === 1 && path.length > 1 ? path.slice(1) : path;
  return p.join(' › ');
}
