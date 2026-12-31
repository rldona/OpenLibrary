/**
 * The house as it is: each piece of furniture drawn with its boards and the books on them by their spines.
 * The books without a place wait on top: choose some and press the board where they go. "Organize" shows
 * how to add, edit and delete rooms, furniture and shelves.
 */
import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api, errorText } from '../api';
import { Link } from '../components/link';
import { useToast } from '../components/snackbar';
import { Spine } from '../components/spines';
import { BusyLabel, EmptyState, ErrorState, LoadingState } from '../components/states';
import { Cover, Icon } from '../components/ui';
import {
  copiesAt,
  moveCopies,
  ON_BOARD,
  roomsOf,
  type Board,
  type Furniture,
  type Move,
  type Place,
} from '../lib/places';
import { flattenLocations, keys, useInvalidate, useLocations } from '../lib/queries';
import { navigate, setParams, useLocation } from '../lib/router';
import { useI18n } from '../i18n';
import { DeleteLocation, LocationEditor, type Editing } from './LocationEditor';

const IN_TRAY = 60;
/** How close to the window (px) a board asks for its books. */
const NEAR = 400;

export function Locations() {
  const { t } = useI18n();
  const { params } = useLocation();
  const tree = useLocations();
  const flat = flattenLocations(tree.data);
  const rooms = roomsOf(flat);
  const room = rooms.find((r) => r.loc.id === params.get('room'));
  const shown = room ? [room] : rooms;
  const [organizing, setOrganizing] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [deleting, setDeleting] = useState<Place | null>(null);
  const [selected, setSelected] = useState<ReadonlyMap<string, Move>>(new Map());
  const [placing, setPlacing] = useState(false);
  const invalidate = useInvalidate();
  const toast = useToast();

  // Where a new room goes: inside the home, when there is only one.
  const roots = flat.filter((l) => !l.parentId);
  const home = roots.length === 1 && roots[0]!.kind === 'home' ? roots[0]! : null;
  const total = flat.reduce((n, l) => n + l.directCount, 0);
  const books = (n: number) => t(n === 1 ? 'locations.bookCount.one' : 'locations.bookCount.other', { n });

  async function put(loc: Place) {
    setPlacing(true);
    const { moved, error } = await moveCopies([...selected.values()], loc.id);
    setPlacing(false);
    setSelected(new Map());
    invalidate();
    // The button that was pressed is gone: the focus stays on its board.
    document.getElementById(boardId(loc))?.focus();
    if (error) return toast(errorText(error, t), { kind: 'error' });
    toast(
      t(moved.length === 1 ? 'locations.placed.one' : 'locations.placed.other', {
        n: moved.length,
        place: loc.name,
      }),
      {
        action: {
          label: t('common.undo'),
          onAction: () =>
            void moveCopies(moved, null).then((back) => {
              invalidate();
              if (back.error) toast(errorText(back.error, t), { kind: 'error' });
            }),
        },
      },
    );
  }

  const createRoom = () => setEditing({ kind: 'create', as: 'room', parent: home });
  // The library without books sends here to create the first room.
  const asked = params.get('new') === 'room' && tree.isSuccess;
  useEffect(() => {
    if (!asked) return;
    setParams({ new: undefined }, { replace: true });
    setEditing({ kind: 'create', as: 'room', parent: home });
  }, [asked, home]);
  const createFurniture = () =>
    setEditing({ kind: 'create', as: 'bookcase', parent: room?.loc ?? rooms[0]?.loc ?? null });

  return (
    <>
      <div className="vh">
        <div>
          <h1 tabIndex={-1}>{t('nav.locations')}</h1>
          <p className="sub">
            {tree.data && flat.length > 0
              ? `${t(rooms.length === 1 ? 'locations.roomCount.one' : 'locations.roomCount.other', { n: rooms.length })} · ${books(total)}`
              : t('locations.subtitle')}
          </p>
        </div>
        {flat.length > 0 && (
          <button
            type="button"
            className={`btn ${organizing ? 'primary' : ''}`}
            aria-pressed={organizing}
            onClick={() => {
              setOrganizing(!organizing);
              setSelected(new Map());
            }}
          >
            {t(organizing ? 'locations.organizeDone' : 'locations.organize')}
          </button>
        )}
      </div>

      {tree.isPending ? (
        <LoadingState />
      ) : tree.isError ? (
        <ErrorState error={tree.error} onRetry={() => void tree.refetch()} />
      ) : !flat.length ? (
        <EmptyState
          icon="shelves"
          title={t('locations.emptyTitle')}
          text={t('locations.emptyText')}
          action={
            <button type="button" className="btn primary" onClick={createRoom}>
              {t('locations.createFirst')}
            </button>
          }
        />
      ) : (
        <>
          {!!tree.data.unassigned && !organizing && (
            <Tray
              total={tree.data.unassigned}
              selected={selected}
              onSelect={setSelected}
              disabled={placing}
            />
          )}
          {rooms.length > 1 && (
            <div className="filters" role="group" aria-label={t('locations.room')}>
              <RoomChip on={!room} name={t('locations.allRooms')} count={total} />
              {rooms.map((r) => (
                <RoomChip key={r.loc.id} on={room === r} name={r.loc.name} count={r.count} id={r.loc.id} />
              ))}
            </div>
          )}
          {organizing && (
            <div className="actions organize">
              <button type="button" className="btn primary" onClick={createFurniture}>
                <Icon name="plus" size={16} /> {t('locations.newFurniture')}
              </button>
              <button type="button" className="btn" onClick={createRoom}>
                <Icon name="plus" size={16} /> {t('locations.newRoom')}
              </button>
              {(room ?? (rooms.length === 1 ? rooms[0] : undefined)) && (
                <EditDelete loc={(room ?? rooms[0]!).loc} onEdit={setEditing} onDelete={setDeleting} named />
              )}
            </div>
          )}
          <div className="house">
            {shown.flatMap((r) =>
              r.furniture.map((f) => (
                <Case
                  key={`${r.loc.id}:${f.loc.id}`}
                  furniture={f}
                  room={room || f.isRoom ? '' : r.loc.name}
                  organizing={organizing}
                  onEdit={setEditing}
                  onDelete={setDeleting}
                  onPut={selected.size ? put : undefined}
                  placing={placing}
                />
              )),
            )}
          </div>
        </>
      )}

      {deleting && <DeleteLocation loc={deleting} all={flat} onClose={() => setDeleting(null)} />}
      {editing && (
        <LocationEditor
          editing={editing}
          all={flat}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            // After the first room comes its furniture: that button is in sight right away.
            if (!flat.length) setOrganizing(true);
          }}
        />
      )}
    </>
  );
}

const boardId = (loc: Place) => `board-${loc.id}`;

function RoomChip({ on, name, count, id }: { on: boolean; name: string; count: number; id?: string }) {
  return (
    <button
      type="button"
      className={`chip-btn ${on ? 'on' : ''}`}
      aria-pressed={on}
      onClick={() => setParams({ room: id }, { replace: true })}
    >
      {name} <span className="muted">{count}</span>
    </button>
  );
}

function EditDelete({
  loc,
  onEdit,
  onDelete,
  named = false,
}: {
  loc: Place;
  onEdit: (e: Editing) => void;
  onDelete: (l: Place) => void;
  /** Says which location on the buttons, where nothing next to them does. */
  named?: boolean;
}) {
  const { t } = useI18n();
  const edit = t('locations.editTitle', { name: loc.name });
  const del = t('locations.deleteName', { name: loc.name });
  return (
    <>
      <button
        type="button"
        className="btn sm ghost"
        aria-label={edit}
        onClick={() => onEdit({ kind: 'edit', loc })}
      >
        {named ? edit : t('common.edit')}
      </button>
      <button type="button" className="btn sm ghost danger" aria-label={del} onClick={() => onDelete(loc)}>
        {named ? del : t('common.delete')}
      </button>
    </>
  );
}

/** The books without a place. Choosing some turns every board into a place to put them. */
function Tray({
  total,
  selected,
  onSelect,
  disabled,
}: {
  total: number;
  selected: ReadonlyMap<string, Move>;
  onSelect: (s: ReadonlyMap<string, Move>) => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const list = useInfiniteQuery({
    queryKey: [...keys.library, 'tray'],
    queryFn: ({ pageParam }) => api.library({ location: 'none', limit: IN_TRAY, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.items.length, 0);
      return last.items.length && loaded < last.total ? loaded : undefined;
    },
  });
  // A page boundary may move while paging: each copy once.
  const copies = [
    ...new Map(
      copiesAt(list.data?.pages.flatMap((p) => p.items) ?? [], null).map((x) => [x.copy.id, x]),
    ).values(),
  ];
  const n = selected.size;

  function toggle(c: Move) {
    const next = new Map(selected);
    if (!next.delete(c.id)) next.set(c.id, { id: c.id, version: c.version });
    onSelect(next);
  }

  return (
    <section className="tray" aria-label={t('locations.tray')}>
      <div className="tray-text">
        <h2>{t(total === 1 ? 'now.unplaced.one' : 'now.unplaced.other', { n: total })}</h2>
        <p className="muted" role="status">
          {n
            ? t(n === 1 ? 'locations.chosen.one' : 'locations.chosen.other', { n })
            : t('locations.trayHint')}
        </p>
        <div className="actions tight">
          {copies.length > 1 && n < copies.length && (
            <button
              type="button"
              className="btn sm"
              disabled={disabled}
              onClick={() =>
                onSelect(new Map(copies.map(({ copy }) => [copy.id, { id: copy.id, version: copy.version }])))
              }
            >
              {t('locations.chooseAll')}
            </button>
          )}
          {n > 0 && (
            <button type="button" className="btn sm" disabled={disabled} onClick={() => onSelect(new Map())}>
              {t('common.cancel')}
            </button>
          )}
        </div>
      </div>
      {list.isError && <ErrorState compact error={list.error} onRetry={() => void list.refetch()} />}
      <div className="tray-books">
        {copies.map(({ item, copy }) => (
          <button
            key={copy.id}
            type="button"
            className="pick"
            aria-pressed={selected.has(copy.id)}
            aria-label={[item.title, item.authors.join(', ')].filter(Boolean).join(', ')}
            title={item.title}
            disabled={disabled}
            onClick={() => toggle(copy)}
          >
            <Cover
              assetId={item.coverAssetId}
              title={item.title}
              authors={item.authors}
              seed={item.editionId}
              decorative
            />
          </button>
        ))}
        {list.hasNextPage && (
          <button
            type="button"
            className="btn sm"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          >
            <BusyLabel busy={list.isFetchingNextPage} busyText={t('common.loading')}>
              {t('locations.moreBooks')}
            </BusyLabel>
          </button>
        )}
      </div>
    </section>
  );
}

function Case({
  furniture,
  room,
  organizing,
  onEdit,
  onDelete,
  onPut,
  placing,
}: {
  furniture: Furniture;
  room: string;
  organizing: boolean;
  onEdit: (e: Editing) => void;
  onDelete: (l: Place) => void;
  onPut?: (l: Place) => Promise<unknown>;
  placing: boolean;
}) {
  const { t } = useI18n();
  const { loc, boards } = furniture;
  return (
    <section className="case" aria-label={room ? `${loc.name}, ${room}` : loc.name}>
      <h2>
        {loc.name} {room && <span className="muted">{room}</span>}
      </h2>
      {organizing && !furniture.isRoom && (
        <div className="actions tight">
          <button
            type="button"
            className="btn sm ghost"
            onClick={() => onEdit({ kind: 'create', as: 'shelf', parent: loc })}
          >
            {t('locations.addShelf')}
          </button>
          <EditDelete loc={loc} onEdit={onEdit} onDelete={onDelete} />
        </div>
      )}
      <div className="case-frame">
        {boards.map((b) => (
          <BoardRow key={b.loc.id} board={b} onPut={onPut} placing={placing}>
            {organizing && b.label && <EditDelete loc={b.loc} onEdit={onEdit} onDelete={onDelete} />}
          </BoardRow>
        ))}
      </div>
    </section>
  );
}

/** True once the element has been near the window: a large house does not ask for every board at once. */
function useSeen(ref: React.RefObject<HTMLElement | null>) {
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (seen || !ref.current) return;
    // Those in sight do not wait for the observer, which only reports once the page paints a frame.
    if (ref.current.getBoundingClientRect().top < innerHeight + NEAR) return setSeen(true);
    const o = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setSeen(true), {
      rootMargin: `${NEAR}px`,
    });
    o.observe(ref.current);
    return () => o.disconnect();
  }, [seen, ref]);
  return seen;
}

function BoardRow({
  board: { loc, label },
  onPut,
  placing,
  children,
}: {
  board: Board;
  onPut?: (l: Place) => Promise<unknown>;
  placing: boolean;
  children?: React.ReactNode;
}) {
  const { t } = useI18n();
  const el = useRef<HTMLDivElement>(null);
  const seen = useSeen(el);
  const n = loc.directCount;
  const list = useQuery({
    queryKey: [...keys.library, 'board', loc.id],
    queryFn: () => api.library({ location: loc.id, deep: false, sort: 'author', limit: ON_BOARD }),
    enabled: seen && n > 0,
  });
  const copies = n ? copiesAt(list.data?.items ?? [], loc.id) : [];
  const more = list.data ? n - copies.length : 0;
  const count = n
    ? t(n === 1 ? 'locations.bookCount.one' : 'locations.bookCount.other', { n })
    : t('locations.emptyBoard');
  const url = `/?location=${loc.id}`;
  return (
    <div className="board" ref={el}>
      <div className="board-label">
        {/* Everything standing here, as a list: the library filtered by the place. */}
        <Link id={boardId(loc)} to={url} aria-label={`${label || loc.name}, ${count}`}>
          {label && <b>{label}</b>} <span>{count}</span>
        </Link>
        {children && <span className="board-actions">{children}</span>}
      </div>
      {list.isError && <ErrorState compact error={list.error} onRetry={() => void list.refetch()} />}
      <div className={`board-books ${n ? '' : 'none'}`} aria-busy={n > 0 && list.isPending}>
        {copies.map(({ item, copy }) => (
          <Spine key={copy.id} item={item} />
        ))}
        {more > 0 && (
          <button type="button" className="btn sm" onClick={() => navigate(url)}>
            {t('locations.andMore', { n: more })}
          </button>
        )}
      </div>
      {onPut && (
        <button
          type="button"
          className="board-put"
          disabled={placing}
          aria-label={t('locations.putIn', { place: label ? loc.path.slice(-2).join(' › ') : loc.name })}
          onClick={() => void onPut(loc)}
        >
          <span>{t('locations.putHere')}</span>
        </button>
      )}
    </div>
  );
}
