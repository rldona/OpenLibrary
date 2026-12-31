/**
 * The app's main navigation (lib/media.ts): links in the header, or a bottom bar with "Add book" in the
 * middle below 900 px. Four destinations: ebooks and favorites are part of the library, and "Covers" and
 * "Backups and transfers" are under Settings, which is the button at the end of the header.
 */
import type { MouseEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { viewIntent } from '../lib/prefetch';
import { navigate } from '../lib/router';
import type { NavMode } from '../lib/media';
import { useI18n } from '../i18n';
import { Icon, Logo } from './ui';

export type View = 'library' | 'ebooks' | 'locations' | 'wishlist' | 'stats' | 'covers' | 'data' | 'settings';

const DESTINATIONS = [
  { view: 'library', to: '/', icon: 'spines', label: 'nav.library' },
  { view: 'locations', to: '/locations', icon: 'shelves', label: 'nav.locations' },
  { view: 'wishlist', to: '/wishlist', icon: 'bookmark', label: 'nav.wishlistShort' },
  { view: 'stats', to: '/stats', icon: 'chart', label: 'nav.stats' },
] as const;

/** The destination a view belongs to. */
const sectionOf = (view: View): View =>
  view === 'ebooks' ? 'library' : view === 'covers' || view === 'data' ? 'settings' : view;

const go = (to: string) => (e: MouseEvent) => {
  // New tab or window: the browser's own business.
  if (e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  navigate(to);
};

export function MainNav({ mode, view, onAdd }: { mode: NavMode; view: View; onAdd: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const section = sectionOf(view);
  const links = DESTINATIONS.map((d) => (
    <a
      key={d.view}
      href={d.to}
      className={`nav ${section === d.view ? 'on' : ''}`}
      aria-current={section === d.view ? 'page' : undefined}
      onClick={go(d.to)}
      {...viewIntent(qc, d.to)}
    >
      {mode === 'bar' && <Icon name={d.icon} size={22} />}
      <span className="nav-label">{t(d.label)}</span>
    </a>
  ));
  if (mode === 'top')
    return (
      <nav className="top-nav" aria-label={t('a11y.mainNav')}>
        {links}
      </nav>
    );
  return (
    <nav className="bottom-bar" aria-label={t('a11y.mainNav')}>
      {links.slice(0, 2)}
      <button type="button" className="add" onClick={onAdd} aria-label={t('book.add')}>
        <Icon name="plus" size={24} />
      </button>
      {links.slice(2)}
    </nav>
  );
}

/** The logo at the start of the header; on compact screens, without the name. */
export function Brand({ mode }: { mode: NavMode }) {
  return (
    <a className="brand" href="/" aria-label="OpenLibrary" onClick={go('/')}>
      <Logo className="logo" />
      {mode === 'top' && <span>OpenLibrary</span>}
    </a>
  );
}

export function SettingsLink({ view }: { view: View }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const on = sectionOf(view) === 'settings';
  return (
    <a
      className={`icon-btn ${on ? 'on' : ''}`}
      href="/settings"
      aria-label={t('nav.settings')}
      aria-current={on ? 'page' : undefined}
      title={t('nav.settings')}
      onClick={go('/settings')}
      {...viewIntent(qc, '/settings')}
    >
      <Icon name="sliders" size={22} />
    </a>
  );
}
