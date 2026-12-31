/** The wishlist's order, kept in the URL like the library's (`?sort=`). By priority, they show in groups. */
import type { WISH_PRIORITIES, WishDTO } from '@openlibrary/contracts/client';
import { foldSearch } from './recent';

export const WISH_SORTS = ['priority', 'added', 'title'] as const;
export type WishSort = (typeof WISH_SORTS)[number];
export type WishPriority = (typeof WISH_PRIORITIES)[number];

export function wishSortOf(params: URLSearchParams): WishSort {
  const sort = params.get('sort') as WishSort;
  return WISH_SORTS.includes(sort) ? sort : 'priority';
}

const RANK: Record<WishPriority, number> = { high: 0, normal: 1, low: 2 };
const newestFirst = (a: WishDTO, b: WishDTO) => b.createdAt.localeCompare(a.createdAt);

/** The wishes in order (ties: newest first). */
export function arrangeWishes(items: readonly WishDTO[], sort: WishSort): WishDTO[] {
  const order: Record<WishSort, (a: WishDTO, b: WishDTO) => number> = {
    priority: (a, b) => RANK[a.priority] - RANK[b.priority] || newestFirst(a, b),
    added: newestFirst,
    title: (a, b) => foldSearch(a.title).localeCompare(foldSearch(b.title)) || newestFirst(a, b),
  };
  return [...items].sort(order[sort]);
}
