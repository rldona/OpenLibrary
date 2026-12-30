/**
 * The covers/table (or spines, where a list has them) choice of a list, remembered across visits and navigation.
 *
 * The URL keeps it too (so a link can open a view), but navigating to another page drops the query
 * string; localStorage is what makes the preference survive coming back to the list.
 */
import { useEffect, useState } from 'react';
import { setParams, useLocation } from './router';

export type ListView = 'grid' | 'table' | 'spines';
const BASIC: readonly ListView[] = ['grid', 'table'];

const PREFIX = 'openlibrary.view.';

function stored(key: string, fallback: ListView, views: readonly ListView[]): ListView {
  try {
    const value = localStorage.getItem(PREFIX + key);
    return views.find((v) => v === value) ?? fallback;
  } catch {
    return fallback;
  }
}

function remember(key: string, view: ListView) {
  try {
    localStorage.setItem(PREFIX + key, view);
  } catch {
    // A browser without storage simply forgets it.
  }
}

export function useListView(
  key: string,
  fallback: ListView = 'grid',
  views: readonly ListView[] = BASIC,
): [ListView, (view: ListView) => void] {
  const { params } = useLocation();
  const param = views.find((v) => v === params.get('view'));
  const [saved, setSaved] = useState<ListView>(() => param ?? stored(key, fallback, views));

  // A view in the URL wins (a shared link) and becomes the new preference. Without it, switching to
  // another list (another key) loads that list's own saved view.
  useEffect(() => {
    if (param) {
      setSaved(param);
      remember(key, param);
    } else {
      setSaved(stored(key, fallback, views));
    }
  }, [fallback, key, param, views]);

  const view = param ?? saved;
  const set = (next: ListView) => {
    setSaved(next);
    remember(key, next);
    setParams({ view: next }, { replace: true });
  };
  return [view, set];
}
