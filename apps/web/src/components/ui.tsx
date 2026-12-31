import { useState, type ReactNode } from 'react';
import { coverUrl } from '../api';
import { useI18n } from '../i18n';

// ---------- Icons (24×24 strokes) ----------
const PATHS: Record<string, string> = {
  back: 'M19 12H5M12 19l-7-7 7-7',
  book: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5zM4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5',
  ebook: 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM9 7h6M9 11h6M11 18.5h2',
  tree: 'M3 21h18M5 21V7l7-4 7 4v14M9 21v-6h6v6M9 10h6',
  spines: 'M4 4h4v16H4zM10 4h4v16h-4zM16.2 5l3.6-.9 3 15-3.6.9z',
  shelves: 'M3 3v18M21 3v18M3 11h18M3 20h18M7 11V5M11 11V6M15 20v-5',
  bookmark: 'M6 3h12v18l-6-4.5L6 21z',
  sliders:
    'M3 7h9M18 7h3M3 17h3M12 17h9M15 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM9 20a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.8 1.2V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 14H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.2-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 3.1V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.7 1.7 0 0 0 21 10h.1a2 2 0 1 1 0 4H21a1.7 1.7 0 0 0-1.6 1z',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-3.5-3.5',
  plus: 'M12 5v14M5 12h14',
  x: 'M18 6 6 18M6 6l12 12',
  pin: 'M12 22s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12zM12 12.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2z',
  grid: 'M3 3h7v9H3zM14 3h7v9h-7zM3 15h7v6H3zM14 15h7v6h-7z',
  heart:
    'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  warn: 'M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 16v-4M12 8h.01',
  check: 'M20 6 9 17l-5-5',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  shelf: 'M3 20h18M5 20V8M9 20V5M13 20V9M17 20l2-12',
  home: 'm3 10 9-7 9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',
  image:
    'M21 15l-5-5L5 21M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
  chev: 'm9 18 6-6-6-6',
  chevDown: 'm6 9 6 6 6-6',
  clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2',
  sort: 'M3 6h18M6 12h12M10 18h4',
  edit: 'M12 20h9M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4z',
  zoomIn: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-3.5-3.5M11 8v6M8 11h6',
  zoomOut: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-3.5-3.5M8 11h6',
  rotate: 'M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5',
  crop: 'M6 2v14a2 2 0 0 0 2 2h14M18 22V8a2 2 0 0 0-2-2H2',
  expand: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7',
  chart: 'M3 3v18h18M8 17V11M13 17V7M18 17v-4',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  upload: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12',
  key: 'M15.5 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0zM12 11v10M12 17h3M12 20h2',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
};
export function Icon({ name, size = 18 }: { name: keyof typeof PATHS | string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d={PATHS[name] ?? ''} />
    </svg>
  );
}

/** App icon: the accent-orange tile with the dark panel and the orange shelf of books, the same artwork as the favicon and the Android launcher. */
export function Logo({ size = 30, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className={className} aria-hidden>
      <rect width="32" height="32" rx="7" fill="#e2925f" />
      <g transform="translate(0 1)">
        <rect x="4.9" y="5.4" width="22.2" height="19.2" rx="2.4" fill="#1a120c" />
        <g transform="translate(3.49 7.13) scale(.2274 .2414)" fill="#e2925f">
          <path d="M14 0h15v62h12v8H14z" />
          <rect x="47" y="2" width="6" height="68" rx="1.5" transform="rotate(-14 50 70)" />
          <rect x="60" y="6" width="13" height="64" rx="2" transform="rotate(-13 66.5 70)" />
          <rect x="81" y="10" width="15" height="60" rx="2" transform="rotate(-17.5 88.5 70)" />
        </g>
      </g>
    </svg>
  );
}

// ---------- Cover ----------
/** Cloth and ink of the generated covers and of every spine: at least 4.5:1 (contrast.test.ts). */
export const PALETTES = [
  ['#7a2b2e', '#fbede4'],
  ['#1e2f55', '#f3ebd6'],
  ['#d9a72e', '#241a05'],
  ['#1f5f6b', '#f1f6f4'],
  ['#e9e1cc', '#2a2118'],
  ['#1d1d1f', '#f2c14e'],
  ['#db6b35', '#1e0d04'],
  ['#93a98e', '#132016'],
  ['#dc979d', '#33101a'],
  ['#4b2f55', '#f4e6ee'],
  ['#8db3cf', '#0e2233'],
  ['#f5f4ef', '#a32a1c'],
  ['#2f5a3c', '#f2ebcb'],
] as const;
const hash = (s: string) => {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  // Mixed once more: similar titles must not end up in the same few colours.
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return (h ^ (h >>> 13)) >>> 0;
};
/** What a book is drawn with when there is no picture of it: always the same for the same book. */
export function bookLook(title: string, seed = '') {
  const h = hash(seed + title);
  const [cloth, ink] = PALETTES[h % PALETTES.length]!;
  return { cloth, ink, h };
}

/**
 * The real cover if there is one; otherwise a cover generated from the title (no image never breaks the UI).
 * Provisional books get a dashed outline.
 */
export function Cover(props: {
  assetId?: string | null;
  src?: string | null;
  title: string;
  authors: string[];
  provisional?: boolean;
  seed?: string;
  className?: string;
  /** Next to the title in the same control: hidden from assistive technology, which already has the title. */
  decorative?: boolean;
  /**
   * The width the cover is shown at (an `<img sizes>` value). With it, a stored cover offers its full-size
   * variant too, for large or dense screens; without it only the 400 px thumbnail is used (grids).
   */
  sizes?: string;
  /** In the first rows of a page: asked for right away and before the rest. */
  eager?: boolean;
}) {
  const { t } = useI18n();
  const [broken, setBroken] = useState(false);
  const src = props.src ?? (props.assetId ? coverUrl(props.assetId) : null);
  const author = props.authors.join(', ');
  if (src && !broken) {
    return (
      <div className={`cover img ${props.provisional ? 'prov' : ''} ${props.className ?? ''}`}>
        <img
          src={src}
          srcSet={
            props.sizes && props.assetId && !props.src
              ? // The full variant is at most 1600 px on its longer side: about 1067 px wide for a 2:3 cover.
                `${coverUrl(props.assetId)} 400w, ${coverUrl(props.assetId, 'full')} 1067w`
              : undefined
          }
          sizes={props.sizes && props.assetId && !props.src ? props.sizes : undefined}
          // The thumbnail's proportion (2:3), so the page does not jump while it loads.
          width={400}
          height={600}
          alt={props.decorative ? '' : t('cover.alt', { title: props.title })}
          loading={props.eager ? 'eager' : 'lazy'}
          fetchPriority={props.eager ? 'high' : undefined}
          decoding="async"
          onError={() => setBroken(true)}
        />
      </div>
    );
  }
  const { cloth, ink, h } = bookLook(props.title, props.seed);
  const style = (h >>> 4) % 5;
  return (
    <div
      className={`cover gen s${style} ${props.provisional ? 'prov' : ''} ${props.className ?? ''}`}
      style={{ '--cloth': cloth, '--cover-ink': ink } as React.CSSProperties}
      role={props.decorative ? undefined : 'img'}
      aria-label={props.decorative ? undefined : t('cover.generated', { title: props.title })}
      aria-hidden={props.decorative || undefined}
    >
      <i className="deco" />
      <span className={`ct ${props.title.length > 40 ? 'long' : ''}`}>{props.title}</span>
      <span className="ca">{author}</span>
      {props.provisional && <span className="tag">{t('book.provisional')}</span>}
    </div>
  );
}

export function Banner({ kind, children }: { kind: 'info' | 'warn' | 'ok' | 'err'; children: ReactNode }) {
  const icon = kind === 'ok' ? 'check' : kind === 'info' ? 'info' : 'warn';
  return (
    <div className={`banner ${kind}`} role={kind === 'err' ? 'alert' : undefined}>
      <Icon name={icon} />
      <div className="grow">{children}</div>
    </div>
  );
}
