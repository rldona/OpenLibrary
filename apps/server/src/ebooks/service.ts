/**
 * Ebooks: keeps the list equal to what a folder of the owner's Google Drive holds. Drive is only read.
 *
 * Nothing leaves the list on one look. Google shows a folder little by little after it is shared, and
 * without an error, so a file has to be absent from two complete looks, some minutes apart. And if many
 * books vanish at once the owner is asked first. A failed look changes nothing.
 */
import { eq, isNull } from 'drizzle-orm';
import {
  EBOOK_KINDS,
  EBOOKS_STALE_MINUTES,
  uuidv7,
  type EbookDTO,
  type EbookFacets,
  type EbookFolders,
  type EbookFormat,
  type EbookPage,
  type EbookQuery,
  type EbookRemovalAnswer,
  type EbookSource,
  type Params,
} from '@openlibrary/contracts';
import type { z } from 'zod';
import type { ServiceAccount } from '../config.js';
import { authorSortKey, fold } from '../catalog/text.js';
import { deleteMeta, getMeta, setMeta, type Db } from '../db/client.js';
import { ebookFiles, ebooks } from '../db/schema.js';
import { DriveError } from '../drive/client.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import type { Fetch } from '../lookup/providers.js';
import { EbooksDrive, type RemoteFile } from './drive.js';
import { formatOf, groupFiles } from './group.js';

const MINUTE = 60_000;
const TICK_MS = MINUTE;
const SCAN_EVERY_MS = 6 * 60 * MINUTE;
const RETRY_AFTER_MS = 30 * MINUTE;
/** Between the two looks that a removal needs. */
export const CONFIRM_AFTER_MS = 10 * MINUTE;
/** A book that is no longer in Drive is kept hidden this long, in case it comes back. */
export const KEEP_MISSING_MS = 30 * 24 * 60 * MINUTE;
/** A look that would remove more books than this, and over half of the list, asks first. */
export const LARGE_REMOVAL = 10;

const STATE_KEY = 'ebooks.state';

type State = {
  folder: { id: string; name: string };
  /** The folder's first complete look, and whether the second one was made. */
  firstScanAt: string | null;
  settled: boolean;
  lastScanAt: string | null;
  lastAttemptAt: string | null;
  nextScanAt: string;
  lastError: { key: string; params?: Params } | null;
  pendingRemoval: number | null;
  /** The owner answered "keep the list" to a large removal: not asked again until it is over. */
  keepList: boolean;
};
type EbookRow = typeof ebooks.$inferSelect;
type FileRow = typeof ebookFiles.$inferSelect;
type Found = RemoteFile & { format: string; kind: EbookFormat['kind'] };
type Translate = (key: string, params?: Params) => string;

const plus = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();
const folderLink = (id: string) => `https://drive.google.com/drive/folders/${encodeURIComponent(id)}`;

/** The id in a folder's link, or the id itself. */
function folderIdOf(input: string): string {
  const id =
    /^https:\/\/drive\.google\.com\/[^?#]*\/folders\/([\w-]{10,})/.exec(input)?.[1] ??
    /^https:\/\/drive\.google\.com\/open\?(?:[^#]*&)?id=([\w-]{10,})/.exec(input)?.[1] ??
    /^[\w-]{10,}$/.exec(input)?.[0];
  if (!id) throw badRequest('errors.ebooksBadLink');
  return id;
}

export class EbooksService {
  private readonly drive: EbooksDrive | null;
  private running: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    private readonly db: Db,
    private readonly account: ServiceAccount | null,
    fetchImpl: Fetch = fetch,
    private readonly now: () => Date = () => new Date(),
    private readonly log: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void } = {
      info: () => undefined,
      warn: () => undefined,
    },
    sleep?: (ms: number) => Promise<void>,
  ) {
    this.drive = account ? new EbooksDrive(fetchImpl, account, now, sleep) : null;
  }

  // ---------- The folder ----------

  private state(): State | null {
    const s = getMeta(this.db, STATE_KEY);
    return s ? (JSON.parse(s) as State) : null;
  }

  private save(s: State): void {
    setMeta(this.db, STATE_KEY, JSON.stringify(s));
  }

  private get client(): EbooksDrive {
    if (!this.drive) throw new HttpError(409, 'ebooks-not-configured', 'errors.ebooksNotConfigured');
    return this.drive;
  }

  private ago(iso: string | null): number {
    return iso ? this.now().getTime() - Date.parse(iso) : Infinity;
  }

  source(t: Translate): EbookSource {
    const s = this.state();
    return {
      available: !!this.account,
      email: this.account?.email ?? null,
      folder: s && { name: s.folder.name, link: folderLink(s.folder.id) },
      scanning: !!this.running,
      settling: !!s && !s.settled,
      lastScanAt: s?.lastScanAt ?? null,
      stale: !!s && this.ago(s.lastAttemptAt) > EBOOKS_STALE_MINUTES * MINUTE,
      lastError: s?.lastError ? t(s.lastError.key, s.lastError.params) : null,
      total: this.visible().length,
      pendingRemoval: s?.pendingRemoval ?? null,
    };
  }

  async folders(): Promise<EbookFolders> {
    return { items: await this.asked(this.client.sharedFolders()) };
  }

  /** Chooses the folder and starts reading it. */
  async connect(input: string): Promise<void> {
    const client = this.client;
    const folder = await this.asked(client.folder(folderIdOf(input)));
    if (this.state()?.folder.id !== folder.id) {
      this.save({
        folder,
        firstScanAt: null,
        settled: false,
        lastScanAt: null,
        lastAttemptAt: null,
        nextScanAt: this.now().toISOString(),
        lastError: null,
        pendingRemoval: null,
        keepList: false,
      });
      // A look at the previous folder may be under way: its answer will be dropped.
      await this.running?.catch(() => undefined);
    }
    this.start();
  }

  disconnect(list: 'keep' | 'delete'): void {
    deleteMeta(this.db, STATE_KEY);
    if (list === 'keep') return;
    const at = this.now().toISOString();
    this.db.transaction((tx) => {
      tx.delete(ebookFiles).run();
      for (const b of tx.select().from(ebooks).where(isNull(ebooks.deletedAt)).all()) {
        const change = { deletedAt: at, updatedAt: at, version: b.version + 1 };
        tx.update(ebooks).set(change).where(eq(ebooks.id, b.id)).run();
      }
    });
  }

  answerRemoval(action: EbookRemovalAnswer['action']): void {
    const s = this.state();
    if (!s?.pendingRemoval) return;
    // Removing looks again first: the books may be back.
    if (action === 'remove') return this.start({ removeMany: true });
    this.save({ ...s, pendingRemoval: null, keepList: true });
  }

  /** A failure of Google while the owner waits, as an answer of the API. */
  private async asked<T>(p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (e) {
      if (!(e instanceof DriveError)) throw e;
      const theirs = e.key === 'errors.ebooksFolderUnreachable' || e.key === 'errors.ebooksBadLink';
      throw new HttpError(theirs ? 400 : 502, theirs ? 'bad-request' : 'ebooks-drive', e.key, e.params);
    }
  }

  // ---------- Looking for changes ----------

  startScheduler(): void {
    this.timer ??= setInterval(() => this.tick(), TICK_MS).unref();
    this.tick();
  }

  /** Starts a look if one is due. */
  tick(): void {
    const s = this.state();
    if (this.drive && s && this.ago(s.nextScanAt) >= 0) this.start();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Looks for changes in the background; does nothing if a look is already under way. */
  start(opts: { removeMany?: boolean } = {}): void {
    void this.client;
    if (!this.state()) throw new HttpError(409, 'ebooks-no-folder', 'errors.ebooksNoFolder');
    this.running ??= this.scan(!!opts.removeMany).finally(() => {
      this.running = null;
    });
  }

  /** Resolves when the look under way ends (tests). */
  async idle(): Promise<void> {
    await this.running;
  }

  private async scan(removeMany: boolean): Promise<void> {
    const before = this.state();
    if (!before) return;
    const lastAttemptAt = this.now().toISOString();
    try {
      // The folder first: listing one that is no longer shared may look like an empty folder.
      const folder = await this.client.folder(before.folder.id);
      const files = await this.client.walk(folder.id);
      const s = this.current(before);
      if (!s) return;
      const books = files.flatMap((f): Found[] => {
        const kind = formatOf(f.name);
        return kind ? [{ ...f, format: kind.format, kind: kind.kind }] : [];
      });
      const result = this.db.transaction(() => {
        const r = this.apply(books, removeMany, s.keepList);
        const at = this.now().toISOString();
        const firstScanAt = s.firstScanAt ?? at;
        const settled = s.settled || this.ago(firstScanAt) >= CONFIRM_AFTER_MS;
        // What waits for a second look: a new folder, files absent for the first time.
        const pending = [settled ? null : firstScanAt, r.absentSince].filter((x) => x !== null);
        this.save({
          ...s,
          folder,
          firstScanAt,
          settled,
          lastScanAt: at,
          lastAttemptAt,
          lastError: null,
          pendingRemoval: s.keepList ? null : r.held,
          keepList: s.keepList && r.held !== null,
          nextScanAt: pending.length ? plus(pending.sort()[0]!, CONFIRM_AFTER_MS) : plus(at, SCAN_EVERY_MS),
        });
        return r;
      });
      this.log.info({ files: books.length, ...result }, 'ebooks scan done');
    } catch (e) {
      const known = e instanceof DriveError;
      this.log.warn(known ? { reason: e.key, ...e.params } : { err: e }, 'ebooks scan failed');
      const s = this.current(before);
      if (!s) return;
      const lastError = known ? { key: e.key, params: e.params } : { key: 'errors.unexpected' };
      this.save({
        ...s,
        lastAttemptAt,
        lastError,
        nextScanAt: plus(this.now().toISOString(), RETRY_AFTER_MS),
      });
    }
  }

  /** The state after waiting for Google, or null if the folder changed or the server is closing. */
  private current(before: State): State | null {
    if (this.stopped) return null;
    const s = this.state();
    return s?.folder.id === before.folder.id ? s : null;
  }

  /**
   * Brings the tables to what a complete look found.
   * `held`: how many books a large removal would take away (they stay). `absentSince`: the
   * first absence that still needs a second look.
   */
  private apply(found: Found[], removeMany: boolean, keepList: boolean) {
    const { db } = this;
    const at = this.now().toISOString();
    const present = new Map(found.map((f) => [f.id, f]));
    const rows = new Map(
      db
        .select()
        .from(ebookFiles)
        .all()
        .map((f) => [f.id, f]),
    );
    const books = new Map(
      db
        .select()
        .from(ebooks)
        .where(isNull(ebooks.deletedAt))
        .all()
        .map((b) => [b.id, b]),
    );

    // A file deleted and uploaded again has another id: the same content, or the same name and place.
    const lost = [...rows.values()].filter((r) => !present.has(r.id));
    const bookOf = new Map([...rows.values()].filter((r) => present.has(r.id)).map((r) => [r.id, r.ebookId]));
    for (const f of found) {
      if (rows.has(f.id)) continue;
      let i = f.md5 ? lost.findIndex((r) => r.md5 === f.md5) : -1;
      if (i < 0) i = lost.findIndex((r) => r.folderId === f.folderId && r.name === f.name);
      if (i < 0) continue;
      const [old] = lost.splice(i, 1);
      bookOf.set(f.id, old!.ebookId);
      rows.delete(old!.id);
      db.delete(ebookFiles).where(eq(ebookFiles.id, old!.id)).run();
    }

    // Absent files: first noted; gone for good if they were already absent some minutes ago.
    let absentSince: string | null = null;
    const going: FileRow[] = [];
    for (const r of lost) {
      if (r.goneAt) continue;
      if (!r.absentSince) {
        absentSince ??= at;
        db.update(ebookFiles).set({ absentSince: at }).where(eq(ebookFiles.id, r.id)).run();
        rows.set(r.id, { ...r, absentSince: at });
      } else if (this.ago(r.absentSince) >= CONFIRM_AFTER_MS) going.push(r);
      else if (!absentSince || r.absentSince < absentSince) absentSince = r.absentSince;
    }

    // Each group is the book that shares most files with it.
    const groups = groupFiles(found, (id) => bookOf.has(id));
    const claims = groups.flatMap((g, group) => {
      const shared = new Map<string, number>();
      for (const f of g.files) {
        const id = bookOf.get(f.id);
        if (id && books.has(id)) shared.set(id, (shared.get(id) ?? 0) + 1);
      }
      return [...shared].map(([id, n]) => ({ group, id, n }));
    });
    const idOf = new Map<number, string>();
    const taken = new Set<string>();
    for (const c of claims.sort((a, b) => b.n - a.n)) {
      if (idOf.has(c.group) || taken.has(c.id)) continue;
      idOf.set(c.group, c.id);
      taken.add(c.id);
    }

    // Books that would be left without files, before touching anything.
    const goingIds = new Set(going.map((f) => f.id));
    const staying = new Set(taken);
    for (const r of lost) if (!r.goneAt && !goingIds.has(r.id)) staying.add(r.ebookId);
    const losing = new Set(going.map((f) => f.ebookId).filter((id) => !staying.has(id)));
    const shown = [...books.values()].filter((b) => !b.missingSince).length;
    const large = losing.size > LARGE_REMOVAL && losing.size > shown / 2;
    const held = large && (keepList || !removeMany) ? losing.size : null;
    if (held === null)
      for (const r of going) {
        db.update(ebookFiles).set({ goneAt: at }).where(eq(ebookFiles.id, r.id)).run();
        rows.set(r.id, { ...r, goneAt: at });
      }

    const created = new Set<string>();
    groups.forEach((g, i) => {
      let id = idOf.get(i);
      if (!id) {
        id = uuidv7();
        const addedAt = g.files.map((f) => f.createdTime).sort()[0]!;
        const row: EbookRow = {
          ...{ id, version: 1, createdAt: at, updatedAt: at, deletedAt: null, missingSince: null, addedAt },
          ...{ title: g.title, sortTitle: sortTitle(g.title), authors: g.authors },
          ...{ sortAuthor: authorSortKey(g.authors), formats: [], folderPath: g.files[0]!.folderPath },
        };
        db.insert(ebooks).values(row).run();
        books.set(id, row);
        created.add(id);
      }
      for (const f of g.files) {
        const row: FileRow = { ...f, ebookId: id, absentSince: null, goneAt: null };
        if (same(rows.get(f.id), row)) continue;
        db.insert(ebookFiles).values(row).onConflictDoUpdate({ target: ebookFiles.id, set: row }).run();
        rows.set(f.id, row);
      }
      idOf.set(i, id);
    });

    // What each book looks like now, written only if it changed.
    const groupOf = new Map([...idOf].map(([i, id]) => [id, groups[i]!]));
    const filesOf = new Map<string, FileRow[]>();
    for (const f of rows.values()) filesOf.set(f.ebookId, [...(filesOf.get(f.ebookId) ?? []), f]);
    let updated = 0;
    for (const b of books.values()) {
      const files = (filesOf.get(b.id) ?? []).filter((f) => !f.goneAt);
      const g = groupOf.get(b.id);
      const next: Partial<EbookRow> = files.length
        ? { formats: formatsOf(files), folderPath: (g?.files[0] ?? files[0]!).folderPath, missingSince: null }
        : { missingSince: b.missingSince ?? at };
      if (g) {
        Object.assign(next, { title: g.title, sortTitle: sortTitle(g.title) });
        Object.assign(next, { authors: g.authors, sortAuthor: authorSortKey(g.authors) });
      }
      // Its files are now part of another book, or it has been missing for long.
      const over = !files.length && (!filesOf.has(b.id) || this.ago(b.missingSince ?? at) > KEEP_MISSING_MS);
      if (over) {
        next.deletedAt = at;
        db.delete(ebookFiles).where(eq(ebookFiles.ebookId, b.id)).run();
      }
      if (same({ ...b, ...next }, b)) continue;
      const version = created.has(b.id) ? 1 : b.version + 1;
      db.update(ebooks)
        .set({ ...next, version, updatedAt: at })
        .where(eq(ebooks.id, b.id))
        .run();
      if (!created.has(b.id)) updated++;
    }
    return { added: created.size, updated, absentSince, held };
  }

  // ---------- The list ----------

  private visible(): EbookRow[] {
    return this.db
      .select()
      .from(ebooks)
      .where(isNull(ebooks.deletedAt))
      .all()
      .filter((b) => !b.missingSince);
  }

  /** Filtered in memory: a personal list is a few thousand short rows. */
  list(q: z.output<typeof EbookQuery>): EbookPage {
    const terms = fold(q.q).match(/[\p{L}\p{N}]+/gu) ?? [];
    const author = q.author && fold(q.author);
    const items = this.visible().filter((b) => {
      if (q.kind && !b.formats.some((f) => f.kind === q.kind)) return false;
      if (author && !b.authors.some((a) => fold(a) === author)) return false;
      const words = terms.length
        ? (fold(`${b.title} ${b.authors.join(' ')}`).match(/[\p{L}\p{N}]+/gu) ?? [])
        : [];
      return terms.every((t) => words.some((w) => w.startsWith(t)));
    });
    const keys: Record<typeof q.sort, (b: EbookRow) => string> = {
      title: (b) => b.sortTitle,
      author: (b) => b.sortAuthor,
      added: () => '',
    };
    const key = keys[q.sort];
    const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    items.sort(
      (a, b) =>
        cmp(key(a), key(b)) ||
        (q.sort === 'added' ? cmp(b.addedAt, a.addedAt) : 0) ||
        cmp(a.sortTitle, b.sortTitle) ||
        cmp(a.id, b.id),
    );
    return { items: items.slice(q.offset, q.offset + q.limit).map(toDTO), total: items.length };
  }

  get(id: string): EbookDTO {
    const b = this.visible().find((x) => x.id === id);
    if (!b) throw notFound();
    return toDTO(b);
  }

  facets(): EbookFacets {
    const books = this.visible();
    const authors = new Map<string, { name: string; count: number }>();
    for (const name of books.flatMap((b) => b.authors)) {
      const a = authors.get(fold(name));
      if (a) a.count++;
      else authors.set(fold(name), { name, count: 1 });
    }
    return {
      kinds: EBOOK_KINDS.map((kind) => ({
        kind,
        count: books.filter((b) => b.formats.some((f) => f.kind === kind)).length,
      })).filter((k) => k.count),
      authors: [...authors.values()].sort((a, b) =>
        authorSortKey([a.name]) < authorSortKey([b.name]) ? -1 : 1,
      ),
    };
  }
}

/** Without the opening "¿", "«"… that would sort before the letters. */
const sortTitle = (title: string) => fold(title).replace(/^[^\p{L}\p{N}]+/u, '') || fold(title);

const toDTO = ({ id, title, authors, formats, folderPath, addedAt }: EbookRow): EbookDTO => ({
  id,
  title,
  authors,
  formats,
  folderPath,
  addedAt,
});

function formatsOf(files: FileRow[]): EbookFormat[] {
  return files
    .map((f) => ({ format: f.format, kind: f.kind, size: f.size, files: 1, link: f.link }))
    .sort(
      (a, b) => EBOOK_KINDS.indexOf(a.kind) - EBOOK_KINDS.indexOf(b.kind) || (a.format < b.format ? -1 : 1),
    );
}

/** Same values, whatever the order of the keys. */
function same<T extends object>(a: T | undefined, b: T): boolean {
  if (!a) return false;
  return (Object.keys(b) as (keyof T)[]).every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
}
