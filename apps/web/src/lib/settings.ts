/** The sections, in order. Covers and "Backups and transfers" keep the addresses they had as pages. */
export const SETTINGS = [
  { id: 'general', to: '/settings/general', label: 'settings.general', hint: 'settings.generalHint' },
  { id: 'covers', to: '/covers', label: 'nav.covers', hint: 'settings.coversHint' },
  { id: 'ebooks', to: '/settings/ebooks', label: 'nav.ebooks', hint: 'settings.ebooksHint' },
  { id: 'data', to: '/data', label: 'settings.data', hint: 'settings.dataHint' },
  { id: 'access', to: '/settings/access', label: 'settings.access', hint: 'settings.accessHint' },
] as const;
export type SettingsSection = (typeof SETTINGS)[number]['id'];

/** The section of an address; none on `/settings` itself, which on a phone is the list of sections. */
export const settingsSectionOf = (path: string): SettingsSection | undefined =>
  SETTINGS.find((s) => path === s.to)?.id;
