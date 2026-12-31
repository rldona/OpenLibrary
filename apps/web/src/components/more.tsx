import { useEffect, useRef } from 'react';
import { useI18n } from '../i18n';

/** How far below the window (px) the end of a list may be when its next page is asked for. */
const AHEAD = 1500;

type Pages = {
  hasNextPage: boolean;
  isFetching: boolean;
  isFetchingNextPage: boolean;
  isError: boolean;
  fetchNextPage: () => Promise<unknown>;
};

/** The end of a paged list: the next page arrives before it is reached. The button is for when it does not. */
export function More({ list, label }: { list: Pages; label: string }) {
  const { t } = useI18n();
  const el = useRef<HTMLDivElement>(null);
  const { hasNextPage, fetchNextPage } = list;
  // After a failure it waits for the button; while the list is being asked for again, for its end.
  const ready = hasNextPage && !list.isFetching && !list.isError;
  useEffect(() => {
    if (!ready || !el.current || typeof IntersectionObserver === 'undefined') return;
    const o = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && void fetchNextPage(), {
      rootMargin: `${AHEAD}px`,
    });
    o.observe(el.current);
    return () => o.disconnect();
  }, [ready, fetchNextPage]);
  if (!hasNextPage) return null;
  return (
    <div className="more" ref={el}>
      <button className="btn" disabled={list.isFetchingNextPage} onClick={() => void fetchNextPage()}>
        {list.isFetchingNextPage ? t('common.loading') : label}
      </button>
    </div>
  );
}
