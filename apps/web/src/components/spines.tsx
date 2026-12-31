/** Books seen from their spine, standing on the boards of a bookcase. */
import type { LibraryItem } from '@openlibrary/contracts/client';
import { memo } from 'react';
import { useBookIntent } from '../lib/prefetch';
import { openBook } from '../lib/router';
import { useI18n } from '../i18n';
import { bookLook } from './ui';

/** As thick as its pages say, within what can be read and pressed. */
export const spineWidth = (pages: number | null) =>
  pages ? Math.max(30, Math.min(104, Math.round(pages * 0.075))) : 34;

type SpineItem = Pick<LibraryItem, 'workId' | 'editionId' | 'title' | 'authors' | 'pages' | 'readingStatus'> &
  Partial<Pick<LibraryItem, 'copies'>>;

/** The author as a spine shows it: only the surname, when both fit. */
function spineAuthor(it: SpineItem) {
  const surname = it.authors[0]?.trim().split(/\s+/).at(-1) ?? '';
  return it.title.length < 17 && surname.length < 13 ? surname : '';
}

/** `current`: the book whose page this is, pulled out from the board. */
export const Spine = memo(function Spine({ item, current = false }: { item: SpineItem; current?: boolean }) {
  const { t } = useI18n();
  const intent = useBookIntent(item);
  const { cloth, ink, h } = bookLook(item.title, item.editionId);
  const reading = item.readingStatus === 'reading';
  const label = [item.title, item.authors.join(', '), reading && t('reading.status.reading')]
    .filter(Boolean)
    .join(', ');
  return (
    <button
      type="button"
      className={`spine ${reading ? 'reading' : ''} ${current ? 'current' : ''}`}
      aria-current={current || undefined}
      style={{ background: cloth, color: ink, width: spineWidth(item.pages), height: 172 + (h % 5) * 9 }}
      aria-label={label}
      title={label}
      onClick={() => openBook(item.workId, item.editionId)}
      {...intent}
    >
      <span>
        <b>{item.title}</b>
        <i>{spineAuthor(item)}</i>
      </span>
    </button>
  );
});

export function SpineWall({ items, busy }: { items: LibraryItem[]; busy?: boolean }) {
  return (
    <ul className={`spine-wall ${busy ? 'stale' : ''}`} aria-busy={busy}>
      {items.map((it) => (
        <li key={it.editionId}>
          <Spine item={it} />
        </li>
      ))}
    </ul>
  );
}
