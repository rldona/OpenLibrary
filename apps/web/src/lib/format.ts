/** Locale-aware formatting. The locale is set by the i18n provider when the language changes. */
let locale = 'en-GB';
export const setFormatLocale = (l: string) => {
  locale = l;
};

/** Languages offered in book forms (ISO 639-1); names come from Intl in the UI language. */
export const BOOK_LANGUAGES = ['es', 'en', 'fr', 'it', 'pt', 'de', 'ca', 'gl', 'eu', 'la'];

export function langName(code: string | null | undefined): string {
  if (!code) return '—';
  try {
    const name = new Intl.DisplayNames([locale], { type: 'language' }).of(code);
    return name ? name.charAt(0).toLocaleUpperCase(locale) + name.slice(1) : code;
  } catch {
    return code;
  }
}

export const fmtDate = (iso: string | null | undefined) =>
  iso
    ? new Date(iso.length === 10 ? `${iso}T00:00` : iso).toLocaleDateString(locale, { dateStyle: 'medium' })
    : '—';

export const fmtDateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) : '—';

/** "5 minutes ago", in the UI language. */
export function fmtAgo(iso: string, now = Date.now()): string {
  const s = Math.min(0, (Date.parse(iso) - now) / 1000);
  const [unit, size] = (
    [
      ['day', 86_400],
      ['hour', 3600],
      ['minute', 60],
    ] as const
  ).find(([, n]) => -s >= n) ?? ['second', 0];
  const f = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  return size ? f.format(Math.round(s / size), unit) : f.format(0, 'second');
}

export function fmtBytes(n: number): string {
  const [unit, size] = n >= 1e9 ? ['GB', 1e9] : n >= 1e6 ? ['MB', 1e6] : ['kB', 1e3];
  return `${(n / Number(size)).toLocaleString(locale, { maximumFractionDigits: 1 })} ${unit}`;
}

export const fmtPrice = (cents: number | null | undefined, currency = 'EUR') =>
  cents == null ? '—' : (cents / 100).toLocaleString(locale, { style: 'currency', currency });

/** Price as typed in a form field, using the locale's decimal separator (12,95 / 12.95). */
export const priceInput = (cents: number | null | undefined) =>
  cents == null ? '' : (cents / 100).toLocaleString(locale, { useGrouping: false, maximumFractionDigits: 2 });

export const today = () => new Date().toISOString().slice(0, 10);

/** "Ana García; Luis Pérez" → ['Ana García', 'Luis Pérez'] */
export const splitList = (s: string) =>
  s
    .split(/[;\n]/)
    .map((x) => x.trim())
    .filter(Boolean);

/** "author, publisher and year", in the UI language. */
export const fmtList = (words: string[]) =>
  new Intl.ListFormat(locale, { type: 'conjunction' }).format(words);
