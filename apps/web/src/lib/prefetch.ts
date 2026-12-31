/** Asks for what is about to be opened: the time between pointing at something and pressing it is enough. */
import { useMemo } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { LibraryItem } from '@openlibrary/contracts/client';
import { api } from '../api';
import { BookPage, Locations, Settings, Stats, Wishlist } from '../pages';
import { boardQuery, keys, workQuery } from './queries';

/** The page's own file; if it fails, opening the page says so. */
const code = (page: { preload: () => Promise<unknown> }) => void page.preload().catch(() => undefined);

/** A pointer that only passes over asks for nothing. */
const INTENT_MS = 60;

function intent(load: () => void) {
  let timer: number | undefined;
  const soon = () => {
    clearTimeout(timer);
    timer = window.setTimeout(load, INTENT_MS);
  };
  const cancel = () => clearTimeout(timer);
  return {
    onPointerEnter: soon,
    onPointerLeave: cancel,
    onFocus: soon,
    onBlur: cancel,
    /** On a touch screen, this is the first news of it. */
    onPointerDown: load,
  };
}

type Opens = Pick<LibraryItem, 'workId'> & Partial<Pick<LibraryItem, 'copies'>>;

/** The handlers of a control that opens a book: its page, and the board where its only copy is. */
export function useBookIntent({ workId, copies }: Opens) {
  const qc = useQueryClient();
  const board = copies?.length === 1 ? copies[0]!.locationId : null;
  return useMemo(
    () =>
      intent(() => {
        code(BookPage);
        void qc.prefetchQuery(workQuery(workId));
        if (board) void qc.prefetchQuery(boardQuery(board));
      }),
    [qc, workId, board],
  );
}

/** The same for the destinations of the navigation. */
export const viewIntent = (qc: QueryClient, to: string) =>
  intent(() => {
    if (to === '/locations') {
      code(Locations);
      void qc.prefetchQuery({ queryKey: keys.locations, queryFn: api.locations });
    } else if (to === '/wishlist') {
      code(Wishlist);
      void qc.prefetchQuery({ queryKey: keys.wishlist, queryFn: api.wishlist });
    } else if (to === '/stats') {
      code(Stats);
      void qc.prefetchQuery({ queryKey: keys.stats, queryFn: api.stats });
    } else if (to === '/settings') code(Settings);
  });
