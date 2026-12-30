/**
 * The places of the house as the locations page draws them, with the same rules as the Android app's
 * core/Shelves.kt: rooms, the furniture in each one and its boards.
 *
 * - A top-level home is not a room: its children are. It only shows as one for the copies placed right there.
 * - Everything below a piece of furniture is a board of it (a box on a shelf reads "Shelf 2 › Box").
 * - What has nothing inside is its own only board, be it a piece of furniture or a room.
 */
import type { LibraryItem, LocationDTO, WorkDetail } from '@openlibrary/contracts/client';
import { api } from '../api';

export type Place = LocationDTO & { path: string[] };
/** Somewhere a book can stand. `label` is empty when the board is the piece of furniture itself. */
export type Board = { loc: Place; label: string };
export type Furniture = { loc: Place; boards: Board[]; isRoom: boolean };
export type Room = { loc: Place; count: number; furniture: Furniture[] };

/** Books drawn on a board; a fuller one ends in a link to all of them. */
export const ON_BOARD = 60;

/** `flat` comes depth first (flattenLocations). */
export function roomsOf(flat: readonly Place[]): Room[] {
  const kids = (id: string | null) => flat.filter((l) => l.parentId === id);
  const below = (id: string, prefix: string[]): Board[] =>
    kids(id).flatMap((l) => {
      const path = [...prefix, l.name];
      return [{ loc: l, label: path.join(' › ') }, ...below(l.id, path)];
    });
  const furnitureOf = (loc: Place): Furniture => {
    const inside = below(loc.id, []);
    const itself = !inside.length || loc.directCount > 0 ? [{ loc, label: '' }] : [];
    return { loc, boards: [...itself, ...inside], isRoom: false };
  };
  const itself = (loc: Place): Furniture => ({ loc, boards: [{ loc, label: '' }], isRoom: true });
  const roomOf = (loc: Place): Room => {
    const inside = kids(loc.id);
    return {
      loc,
      count: loc.copyCount,
      furniture: [
        ...(!inside.length || loc.directCount > 0 ? [itself(loc)] : []),
        ...inside.map(furnitureOf),
      ],
    };
  };
  return kids(null).flatMap((top) => {
    if (top.kind !== 'home' || !kids(top.id).length) return [roomOf(top)];
    const own = top.directCount > 0 ? [{ loc: top, count: top.directCount, furniture: [itself(top)] }] : [];
    return [...own, ...kids(top.id).map(roomOf)];
  });
}

/** Ids of a location and all of its sub-locations. */
export function subtreeOf(flat: readonly { id: string; parentId: string | null }[], id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const l of flat) {
      if (l.parentId && out.has(l.parentId) && !out.has(l.id)) {
        out.add(l.id);
        grew = true;
      }
    }
  }
  return out;
}

/** One entry per copy standing at `locationId`: an edition may have copies in several places. */
export const copiesAt = (items: readonly LibraryItem[], locationId: string | null) =>
  items.flatMap((item) =>
    item.copies.filter((c) => c.locationId === locationId).map((copy) => ({ item, copy })),
  );

export type Move = { id: string; version: number };

const versionIn = (work: WorkDetail, copyId: string) =>
  work.editions.flatMap((e) => e.copies).find((c) => c.id === copyId)?.version;

/**
 * Moves the copies one by one and returns those moved with their new version (to undo it). When one fails
 * the rest stay where they are: `error` says why.
 */
export async function moveCopies(
  copies: readonly Move[],
  locationId: string | null,
): Promise<{ moved: Move[]; error?: unknown }> {
  const moved: Move[] = [];
  for (const c of copies) {
    try {
      const work = await api.patchCopy(c.id, { baseVersion: c.version, fields: { locationId } });
      moved.push({ id: c.id, version: versionIn(work, c.id) ?? c.version + 1 });
    } catch (error) {
      return { moved, error };
    }
  }
  return { moved };
}

const PAGE = 500;

/** Deletes a location with everything inside it, once its copies are in `moveTo` (null: without a place). */
export async function deletePlace(flat: readonly Place[], id: string, moveTo: string | null): Promise<void> {
  const inside = subtreeOf(flat, id);
  const items: LibraryItem[] = [];
  if (flat.find((l) => l.id === id)?.copyCount)
    for (;;) {
      const page = await api.library({ location: id, limit: PAGE, offset: items.length });
      items.push(...page.items);
      if (!page.items.length || items.length >= page.total) break;
    }
  const copies = new Map(
    items
      .flatMap((it) => it.copies.filter((c) => c.locationId && inside.has(c.locationId)))
      .map((c) => [c.id, c]),
  );
  const { error } = await moveCopies([...copies.values()], moveTo);
  if (error) throw error;
  // Children first: the server only deletes an empty location.
  for (const l of [...flat].reverse()) if (inside.has(l.id)) await api.deleteLocation(l.id);
}
