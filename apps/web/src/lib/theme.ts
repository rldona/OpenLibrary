/**
 * The interface's theme: the system's unless light or dark is chosen in Settings. The choice is kept in this
 * browser and set on <html data-theme>, which styles.css follows.
 */
import { useSyncExternalStore } from 'react';

export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

const STORAGE_KEY = 'ol.theme';
const listeners = new Set<() => void>();

function saved(): Theme {
  try {
    return THEMES.find((x) => x === localStorage.getItem(STORAGE_KEY)) ?? 'system';
  } catch {
    // Storage unavailable (private mode): the system's.
    return 'system';
  }
}
let theme = saved();

/** Before the first render, so the page is never drawn in the other theme. */
export function applyTheme() {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

export function setTheme(next: Theme) {
  theme = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Not remembered; it still applies for this visit.
  }
  applyTheme();
  listeners.forEach((l) => l());
}

export const useTheme = (): Theme =>
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => theme,
  );
