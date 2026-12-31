import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  LibraryItem,
  LibraryQuery,
  LocationDTO,
  LocationKind,
  WorkDetail,
} from '@openlibrary/contracts/client';
import { api } from '../src/api';
import { roomsOf } from '../src/lib/places';
import { flattenLocations } from '../src/lib/queries';
import { Locations } from '../src/pages/Locations';
import { axeViolations, renderUi } from './render';

/** A tiny server: places by id, and where each copy is. */
type Loc = { id: string; parentId: string | null; name: string; kind: LocationKind };
let places: Loc[];
let copies: Record<string, { at: string | null; version: number }>;

const under = (id: string): string[] => [
  id,
  ...places.filter((l) => l.parentId === id).flatMap((l) => under(l.id)),
];
const countIn = (ids: string[]) => Object.values(copies).filter((c) => c.at && ids.includes(c.at)).length;
const tree = () => ({
  items: places.map((l) => ({
    ...l,
    version: 1,
    sortOrder: 0,
    copyCount: countIn(under(l.id)),
    directCount: countIn([l.id]),
  })) as unknown as LocationDTO[],
  unassigned: Object.values(copies).filter((c) => !c.at).length,
});
const item = (title: string): LibraryItem => ({
  editionId: `e-${title}`,
  workId: `w-${title}`,
  title,
  subtitle: null,
  authors: ['Ana Ruiz'],
  subjects: [],
  publisher: null,
  publishedYear: null,
  language: 'es',
  isbn13: null,
  coverAssetId: null,
  metadataStatus: 'complete',
  editionCount: 1,
  copies: [
    {
      id: title,
      code: title,
      version: copies[title]!.version,
      locationId: copies[title]!.at,
      locationPath: [],
    },
  ],
  lastAcquiredOn: null,
  pages: 300,
  readingStatus: 'pending',
  favorite: false,
  rating: null,
});

beforeEach(() => {
  history.replaceState(null, '', '/locations');
  places = [
    { id: 'home', parentId: null, name: 'Home', kind: 'home' },
    { id: 'living', parentId: 'home', name: 'Living room', kind: 'room' },
    { id: 'case', parentId: 'living', name: 'Main bookcase', kind: 'bookcase' },
    { id: 's1', parentId: 'case', name: 'Shelf 1', kind: 'shelf' },
    { id: 's2', parentId: 'case', name: 'Shelf 2', kind: 'shelf' },
    { id: 'attic', parentId: 'home', name: 'Attic', kind: 'room' },
  ];
  copies = {
    Dune: { at: 's1', version: 3 },
    Niebla: { at: null, version: 1 },
    Rayuela: { at: null, version: 5 },
  };
  vi.spyOn(api, 'locations').mockImplementation(async () => tree());
  vi.spyOn(api, 'library').mockImplementation(async (q: LibraryQuery) => {
    const ids = q.location === 'none' ? null : q.deep === false ? [q.location!] : under(q.location!);
    const items = Object.keys(copies)
      .filter((k) => (ids ? !!copies[k]!.at && ids.includes(copies[k]!.at!) : !copies[k]!.at))
      .map(item);
    return { items, total: items.length, tookMs: 1 };
  });
  vi.spyOn(api, 'patchCopy').mockImplementation(async (id, p) => {
    const c = copies[id]!;
    expect(p.baseVersion).toBe(c.version);
    copies[id] = { at: p.fields.locationId ?? null, version: c.version + 1 };
    return { editions: [{ copies: [{ id, version: c.version + 1 }] }] } as unknown as WorkDetail;
  });
  vi.spyOn(api, 'createLocation').mockImplementation(async (b) => {
    places.push({ id: `n${places.length}`, parentId: b.parentId ?? null, name: b.name, kind: b.kind! });
    return tree();
  });
  vi.spyOn(api, 'deleteLocation').mockImplementation(async (id) => {
    if (places.some((l) => l.parentId === id) || countIn([id])) throw new Error('not empty');
    places = places.filter((l) => l.id !== id);
    return tree();
  });
});

const page = () => (
  <main>
    <Locations />
  </main>
);

describe('rooms and furniture', () => {
  it('leaves the home out, and draws what has nothing inside as its own board', () => {
    const rooms = roomsOf(flattenLocations(tree()));
    expect(rooms.map((r) => [r.loc.name, r.count])).toEqual([
      ['Living room', 1],
      ['Attic', 0],
    ]);
    expect(rooms[0]!.furniture.map((f) => f.boards.map((b) => b.label))).toEqual([['Shelf 1', 'Shelf 2']]);
    expect(rooms[1]!.furniture).toMatchObject([{ isRoom: true, boards: [{ label: '' }] }]);
  });

  it('keeps in sight the books placed straight in a home, a room or a bookcase, and what is on a shelf', () => {
    copies.Dune!.at = 'home';
    copies.Niebla!.at = 'living';
    copies.Rayuela!.at = 'case';
    places.push({ id: 'box', parentId: 's1', name: 'Box', kind: 'box' });
    const rooms = roomsOf(flattenLocations(tree()));
    expect(rooms.map((r) => [r.loc.name, r.count])).toEqual([
      ['Home', 1],
      ['Living room', 2],
      ['Attic', 0],
    ]);
    expect(rooms[1]!.furniture.map((f) => [f.loc.name, f.boards.map((b) => b.label)])).toEqual([
      ['Living room', ['']],
      ['Main bookcase', ['', 'Shelf 1', 'Shelf 1 › Box', 'Shelf 2']],
    ]);
  });
});

describe('locations page', () => {
  it('draws the furniture with its books, and one room at a time', async () => {
    renderUi(page());
    const bookcase = within(await screen.findByRole('region', { name: 'Main bookcase, Living room' }));
    expect(await bookcase.findByRole('button', { name: 'Dune, Ana Ruiz' })).toBeTruthy();
    expect(bookcase.getByRole('link', { name: 'Shelf 2, empty' })).toBeTruthy();
    expect(await axeViolations(document.body)).toEqual([]);

    await userEvent.click(screen.getByRole('button', { name: 'Attic 0' }));
    expect(location.search).toBe('?room=attic');
    expect(screen.queryByRole('region', { name: /Main bookcase/ })).toBeNull();
    expect(screen.getByRole('region', { name: 'Attic' })).toBeTruthy();
  });

  it('puts the chosen books on a shelf, and takes them back with "Undo"', async () => {
    renderUi(page());
    await userEvent.click(await screen.findByRole('button', { name: 'Choose all' }));
    expect(screen.getByText('2 chosen. Press the shelf where they go.')).toBeTruthy();
    expect(await axeViolations(document.body)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Put here: Main bookcase › Shelf 2' }));
    await screen.findByText('2 books put in Shelf 2');
    expect(copies.Niebla).toEqual({ at: 's2', version: 2 });
    expect(document.activeElement?.id).toBe('board-s2');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Books without a place' })).toBeNull());

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(copies.Rayuela).toEqual({ at: null, version: 7 }));
    expect(copies.Niebla!.at).toBeNull();
  });

  it('creates a piece of furniture with its shelves', async () => {
    renderUi(page());
    await userEvent.click(await screen.findByRole('button', { name: 'Organize' }));
    expect(await axeViolations(document.body)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'New piece of furniture' }));
    await userEvent.type(screen.getByLabelText('Name'), 'Low unit');
    await userEvent.selectOptions(screen.getByLabelText('Shelves'), '2');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const unit = within(await screen.findByRole('region', { name: 'Low unit, Living room' }));
    expect(unit.getAllByRole('link').map((l) => l.getAttribute('aria-label'))).toEqual([
      'Shelf 1, empty',
      'Shelf 2, empty',
    ]);
  });

  it('deletes a bookcase with its shelves once its books are somewhere else', async () => {
    renderUi(page());
    await userEvent.click(await screen.findByRole('button', { name: 'Organize' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete "Main bookcase"' }));
    const dialog = within(screen.getByRole('alertdialog'));
    expect(dialog.getByText(/The 2 places inside it are deleted too/)).toBeTruthy();
    await userEvent.selectOptions(dialog.getByRole('combobox'), 'attic');
    await userEvent.click(dialog.getByRole('button', { name: 'Delete' }));
    await screen.findByText('Location deleted');
    expect(places.map((l) => l.id)).toEqual(['home', 'living', 'attic']);
    expect(copies.Dune!.at).toBe('attic');
  });

  it('coming from the empty library opens the first room, and then offers its furniture', async () => {
    places = [];
    copies = {};
    history.replaceState(null, '', '/locations?new=room');
    renderUi(<Locations />);
    const dialog = within(await screen.findByRole('dialog', { name: 'New room' }));
    expect(location.search).toBe('');
    await userEvent.type(dialog.getByRole('textbox'), 'Study');
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('button', { name: 'New piece of furniture' })).toBeTruthy();
  });
});
