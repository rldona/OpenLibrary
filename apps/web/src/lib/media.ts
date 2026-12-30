/**
 * The two shapes of the shell: a header with the navigation in it, and below 900 px a compact header with a
 * bottom navigation bar. The CSS follows the class the shell puts on `.app` (`nav-top`, `nav-bar`); dialogs
 * fill the screen below 600 px (styles.css).
 */
import { useSyncExternalStore } from 'react';

export type NavMode = 'bar' | 'top';
export const COMPACT_QUERY = '(max-width: 899.98px)';

const query = () => (typeof window.matchMedia === 'function' ? window.matchMedia(COMPACT_QUERY) : null);

const snapshot = (): NavMode => (query()?.matches ? 'bar' : 'top');

function subscribe(cb: () => void) {
  const q = query();
  q?.addEventListener('change', cb);
  return () => q?.removeEventListener('change', cb);
}

export const useNavMode = () => useSyncExternalStore(subscribe, snapshot);
