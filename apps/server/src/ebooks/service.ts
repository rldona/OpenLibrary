/**
 * Ebooks: keeps the list equal to what a folder of the owner's Google Drive holds. Drive is only read.
 *
 * Nothing leaves the list on one look. Google shows a folder little by little after it is shared, and
 * without an error, so a file has to be absent from two complete looks, some minutes apart. And if many
 * books vanish at once the owner is asked first. A failed look changes nothing.
 *
 * After a look, the data and covers of the new files are read in the background, and what the owner
 * corrected (`ownerFields`) is never overwritten.
 *
 * The covers chosen in OpenReader come from another folder (openreader.ts). They go before the ones inside
 * the files and after the owner's corrections here. A failure there never affects the list.
 */
import { and, eq, gt, inArray, isNotNull, isNull, ne, notInArray } from 'drizzle-orm';
import {
  EBOOK_KINDS,
  EBOOKS_STALE_MINUTES,
  uuidv7,
  type EbookDTO,
  type EbookFacets,
  type EbookField,
  type EbookFields,
  type EbookFolders,
  type EbookFormat,
  type EbookMarks,
  type EbookPage,
  type EbookPatch,
  type EbookQuery,
  type EbookRemovalAnswer,
  type EbookSource,
  type ExportEbook,
  type Params,
} from '@openlibrary/contracts';
import type { z } from 'zod';
import type { AssetService } from '../assets/service.js';
import type { ServiceAccount } from '../config.js';
import { ConflictError, recordChange } from '../catalog/changes.js';
import { authorSortKey, fold } from '../catalog/text.js';
import { deleteMeta, getMeta, setMeta, type Db } from '../db/client.js';
import { changeLog, ebookFiles, ebooks } from '../db/schema.js';
import { DriveError } from '../drive/client.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import type { Fetch } from '../lookup/providers.js';
import { describe } from './describe.js';
import { EbooksDrive, type RemoteFile } from './drive.js';
import { formatOf, groupFiles } from './group.js';
import { findOpenReader, markOf, readCover } from './openreader.js';
import { paperOf } from './paper.js';
import { aboutTheFile, isReadable, readFile, storePicture, type ReadResult } from './reader.js';

const MINUTE = 60_000;
const TICK_MS = MINUTE;
const SCAN_EVERY_MS = 6 * 60 * MINUTE;
/** Between looks at OpenReader's covers: one or two short requests when nothing changed. */
export const COVERS_EVERY_MS = 10 * MINUTE;
const RETRY_AFTER_MS = 30 * MINUTE;
/** Between the two looks that a removal needs. */
export const CONFIRM_AFTER_MS = 10 * MINUTE;
/** A book that is no longer in Drive is kept hidden this long, in case it comes back. */
export const KEEP_MISSING_MS = 30 * 24 * 60 * MINUTE;
/** A look that would remove more books than this, and over half of the list, asks first. */
export const LARGE_REMOVAL = 10;

/** Files read at the same time. Each one takes a few seconds, almost all of them waiting for Google. */
const READERS = 3;
/** Failures in a row after which reading waits: one file alone must not stop the others. */
const MAX_FAILURES = 3;

const STATE_KEY = 'ebooks.state';
/** There is something here only while OpenReader's folder is shared. */
const OPENREADER_KEY = 'ebooks.openreader';

/** What the owner says of a book and no file can: never listed as a correction. */
const MARKS = new Set<string>(['favorite', 'hidden', 'notes']);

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
type OpenReaderState = { changedAt: string | null };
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
  private reading: Promise<void> | null = null;
  /** After a failure of Google, when to go on reading files. */
  private readAfter = 0;
  private covering: Promise<void> | null = null;
  /** When to look at OpenReader's covers again, and the state they were in when all of them were read. */
  private coversAfter = 0;
  private coversMark: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private readonly paper: ReturnType<typeof paperOf>;

  constructor(
    private readonly db: Db,
    private readonly assets: AssetService,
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
    this.paper = paperOf(db);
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
      unread: s ? this.unread().length : 0,
      total: this.visible().length,
      hidden: this.visible().filter((b) => b.hidden).length,
      pendingRemoval: s?.pendingRemoval ?? null,
      openReader: s && this.openReader(),
    };
  }

  private openReader(): EbookSource['openReader'] {
    const saved = getMeta(this.db, OPENREADER_KEY);
    if (!saved) return null;
    const { changedAt } = JSON.parse(saved) as OpenReaderState;
    const covers = new Set(
      this.db
        .select({ id: ebookFiles.readerCoverId })
        .from(ebookFiles)
        .where(and(isNotNull(ebookFiles.readerCoverId), isNull(ebookFiles.goneAt)))
        .all()
        .map((f) => f.id),
    );
    return { covers: this.visible().filter((b) => covers.has(b.coverAssetId)).length, changedAt };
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
    deleteMeta(this.db, OPENREADER_KEY);
    if (list === 'keep') return;
    const at = this.now().toISOString();
    this.db.transaction((tx) => {
      tx.delete(ebookFiles).run();
      for (const b of tx.select().from(ebooks).where(isNull(ebooks.deletedAt)).all()) {
        this.write(b, { deletedAt: at });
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
    if (!this.drive || !s) return;
    if (this.ago(s.nextScanAt) >= 0) this.start();
    else {
      this.startReading();
      this.startCovers();
    }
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

  /** Resolves when the look under way ends, and the reading of files after it (tests). */
  async idle(): Promise<void> {
    await this.running;
    await Promise.all([this.reading, this.covering]);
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
      this.readAfter = 0;
      this.startReading();
      // Also when nothing changed there: the books may be new here.
      this.coversAfter = 0;
      this.coversMark = null;
      this.startCovers();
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
    /** The file whose place a new upload takes. */
    const previous = new Map<string, FileRow>();
    const bookOf = new Map([...rows.values()].filter((r) => present.has(r.id)).map((r) => [r.id, r.ebookId]));
    for (const f of found) {
      if (rows.has(f.id)) continue;
      let i = f.md5 ? lost.findIndex((r) => r.md5 === f.md5) : -1;
      if (i < 0) i = lost.findIndex((r) => r.folderId === f.folderId && r.name === f.name);
      if (i < 0) continue;
      const [old] = lost.splice(i, 1);
      bookOf.set(f.id, old!.ebookId);
      previous.set(f.id, old!);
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
        const files = g.files.map((f) => ({
          ...f,
          ...{ absentSince: null, data: null, coverAssetId: null, readerCoverId: null },
        }));
        const row: EbookRow = {
          ...{ id, version: 1, createdAt: at, updatedAt: at, deletedAt: null, missingSince: null, addedAt },
          ...{ favorite: false, hidden: false, notes: '' },
          ...{ ...sorted(describe(files)), ownerFields: [], formats: [], folderPath: files[0]!.folderPath },
        };
        db.insert(ebooks).values(row).run();
        books.set(id, row);
        created.add(id);
      }
      for (const f of g.files) {
        const before = rows.get(f.id) ?? previous.get(f.id);
        const read = { ...readBefore(f, before), ...readerCoverBefore(f, before) };
        const row: FileRow = { ...f, ...read, ebookId: id, absentSince: null, goneAt: null };
        if (same(rows.get(f.id), row)) continue;
        db.insert(ebookFiles).values(row).onConflictDoUpdate({ target: ebookFiles.id, set: row }).run();
        rows.set(f.id, row);
      }
      idOf.set(i, id);
    });

    // What each book looks like now, written only if it changed.
    const filesOf = new Map<string, FileRow[]>();
    for (const f of rows.values()) filesOf.set(f.ebookId, [...(filesOf.get(f.ebookId) ?? []), f]);
    let updated = 0;
    for (const b of books.values()) {
      const files = (filesOf.get(b.id) ?? []).filter((f) => !f.goneAt);
      const next: Partial<EbookRow> = files.length
        ? { ...fromFiles(b, files), missingSince: null }
        : { missingSince: b.missingSince ?? at };
      // Its files are now part of another book, or it has been missing for long.
      const over = !files.length && (!filesOf.has(b.id) || this.ago(b.missingSince ?? at) > KEEP_MISSING_MS);
      if (over) {
        next.deletedAt = at;
        db.delete(ebookFiles).where(eq(ebookFiles.ebookId, b.id)).run();
      }
      if (this.write(created.has(b.id) ? { ...b, version: 0 } : b, next) && !created.has(b.id)) updated++;
    }
    return { added: created.size, updated, absentSince, held };
  }

  /**
   * Writes what changes in a book, if anything does, and logs it for the sync. Without a session it is
   * the files' doing. Call it inside a transaction.
   */
  private write(b: EbookRow, next: Partial<EbookRow>, sessionId: string | null = null): boolean {
    const changed = (Object.keys(next) as (keyof EbookRow)[]).filter((k) => !equal(b[k], next[k]));
    if (!changed.length) return false;
    const at = this.now().toISOString();
    const version = b.version + 1;
    this.db
      .update(ebooks)
      .set({ ...next, version, updatedAt: at })
      .where(eq(ebooks.id, b.id))
      .run();
    const op = next.deletedAt ? 'delete' : version === 1 ? 'create' : 'update';
    const fields = Object.fromEntries(changed.map((k) => [k, next[k]]));
    recordChange(this.db, 'ebook', b.id, op, version, op === 'delete' ? {} : fields, at, sessionId);
    return true;
  }

  // ---------- Reading the files ----------

  private unread(): { id: string }[] {
    return this.db
      .select({ id: ebookFiles.id })
      .from(ebookFiles)
      .where(
        and(eq(ebookFiles.readState, 'pending'), isNull(ebookFiles.goneAt), isNull(ebookFiles.absentSince)),
      )
      .orderBy(ebookFiles.name)
      .all();
  }

  /** Reads the pending files in the background; does nothing if that is already under way. */
  private startReading(): void {
    if (this.reading || this.stopped || this.now().getTime() < this.readAfter) return;
    this.reading = this.readFiles().finally(() => {
      this.reading = null;
    });
  }

  private async readFiles(): Promise<void> {
    const taken = new Set<string>();
    const counts = { done: 0, failed: 0 };
    let failures = 0;
    const reader = async () => {
      while (failures < MAX_FAILURES && !this.stopped && this.state()) {
        const next = this.unread().find((f) => !taken.has(f.id));
        if (!next) return;
        taken.add(next.id);
        const file = this.db.select().from(ebookFiles).where(eq(ebookFiles.id, next.id)).get()!;
        try {
          const read = await readFile(this.client, this.assets, file);
          if (this.stopped) return;
          this.keepRead(file, read);
          failures = 0;
          counts[read.readState === 'done' ? 'done' : 'failed']++;
        } catch (e) {
          // Still pending: tried again later.
          failures++;
          this.readAfter = this.now().getTime() + RETRY_AFTER_MS;
          const reason = e instanceof DriveError ? { reason: e.key, ...e.params } : { err: e };
          this.log.warn(reason, 'ebook file not read');
        }
      }
    };
    await Promise.all(Array.from({ length: READERS }, reader));
    if (taken.size) this.log.info(counts, 'ebooks files read');
  }

  /** Stores what was read, unless the file changed or left meanwhile. */
  private keepRead(file: FileRow, read: ReadResult): void {
    this.db.transaction((tx) => {
      const now = tx.select().from(ebookFiles).where(eq(ebookFiles.id, file.id)).get();
      if (!now || !sameContent(now, file)) return;
      tx.update(ebookFiles).set(read).where(eq(ebookFiles.id, file.id)).run();
      const b = tx.select().from(ebooks).where(eq(ebooks.id, now.ebookId)).get();
      if (b && !b.deletedAt) this.write(b, fromFiles(b, this.filesOf(b.id)));
    });
  }

  // ---------- The covers chosen in OpenReader ----------

  /** Looks for them in the background; does nothing if that is already under way or was done just now. */
  private startCovers(): void {
    const at = this.now().getTime();
    if (this.covering || this.stopped || at < this.coversAfter) return;
    this.coversAfter = at + COVERS_EVERY_MS;
    this.covering = this.readCovers()
      .catch((e: unknown) => {
        const reason = e instanceof DriveError ? { reason: e.key, ...e.params } : { err: e };
        this.log.warn(reason, 'OpenReader covers not read');
      })
      .finally(() => {
        this.covering = null;
      });
  }

  /**
   * Brings the covers chosen since the last time. A folder that is not there, or a book it does not have,
   * changes nothing: Google may show only part of what there is.
   */
  private async readCovers(): Promise<void> {
    const found = await findOpenReader(this.client);
    if (!found || this.stopped || !this.state()) return;
    if (!getMeta(this.db, OPENREADER_KEY)) this.saveOpenReader({ changedAt: null });
    if (found.mark === this.coversMark) return;
    const covers = await found.covers();
    let changed = 0;
    let complete = true;
    for (const [sha256, file] of covers) {
      const rows = this.db.select().from(ebookFiles).where(eq(ebookFiles.sha256, sha256)).all();
      const mark = file && markOf(file);
      if (!rows.some((r) => r.readerCoverMark !== mark)) continue;
      let id: string | null = null;
      if (file)
        try {
          const picture = await readCover(this.client, file);
          id = picture && (await storePicture(this.assets, picture));
        } catch (e) {
          // This file alone cannot be read; the others may.
          if (!(e instanceof DriveError && aboutTheFile(e))) throw e;
          complete = false;
          continue;
        }
      if (this.stopped || !this.state()) return;
      if (this.keepCover(sha256, id, mark)) {
        changed++;
        this.saveOpenReader({ changedAt: this.now().toISOString() });
      }
    }
    // A look at the folder in the meantime may have brought books that were not there.
    if (complete && this.coversAfter) this.coversMark = found.mark;
    if (changed) this.log.info({ covers: changed }, 'OpenReader covers read');
  }

  private saveOpenReader(s: OpenReaderState): void {
    setMeta(this.db, OPENREADER_KEY, JSON.stringify(s));
  }

  /** Whether some book shows another cover. */
  private keepCover(sha256: string, id: string | null, mark: string | null): boolean {
    return this.db.transaction((tx) => {
      const same = eq(ebookFiles.sha256, sha256);
      tx.update(ebookFiles).set({ readerCoverId: id, readerCoverMark: mark }).where(same).run();
      const books = tx.selectDistinct({ id: ebookFiles.ebookId }).from(ebookFiles).where(same).all();
      return books
        .map(({ id }) => {
          const b = tx.select().from(ebooks).where(eq(ebooks.id, id)).get();
          const files = this.filesOf(id);
          return !!b && !b.deletedAt && files.length > 0 && this.write(b, fromFiles(b, files));
        })
        .some(Boolean);
    });
  }

  private filesOf(ebookId: string): FileRow[] {
    return this.db
      .select()
      .from(ebookFiles)
      .where(and(eq(ebookFiles.ebookId, ebookId), isNull(ebookFiles.goneAt)))
      .all();
  }

  // ---------- Corrections ----------

  /**
   * With `baseVersion`, a field that another device of the owner changed since is a conflict and nothing is
   * applied. What the files changed is not: a correction always wins over them.
   */
  update(
    id: string,
    { baseVersion, fields, useFile }: z.output<typeof EbookPatch>,
    sessionId: string | null,
  ): EbookDTO {
    this.db.transaction(() => {
      const b = this.row(id);
      const cover = fields.coverAssetId;
      if (cover && !this.assets.get(cover)) throw badRequest('errors.coverNotFound');
      const changed = (Object.keys(fields) as (keyof typeof fields)[]).filter(
        (k) => fields[k] !== undefined && !equal(b[k], fields[k]),
      );
      if (baseVersion !== undefined) {
        if (baseVersion > b.version) throw badRequest('errors.baseVersionAhead');
        const touched = this.correctedSince(id, baseVersion, sessionId);
        const conflicts = changed.filter((k) => touched.has(k));
        if (conflicts.length)
          throw new ConflictError('ebook', {
            currentVersion: b.version,
            conflicts: conflicts.map((field) => ({ field, current: b[field], yours: fields[field] })),
          });
      }
      const corrections = changed.filter((k): k is EbookField => !MARKS.has(k));
      this.correct(b, fields, corrections, useFile, sessionId);
    });
    return this.get(id);
  }

  /** Writes the owner's words over what the files say. False if nothing changes. */
  private correct(
    b: EbookRow,
    fields: Partial<EbookFields & EbookMarks>,
    corrections: EbookField[],
    useFile: EbookField[],
    sessionId: string | null,
  ): boolean {
    const ownerFields = [...new Set([...b.ownerFields, ...corrections])]
      .filter((k) => !useFile.includes(k))
      .sort();
    const next = { ...b, ...fields, ownerFields };
    const files = this.filesOf(b.id);
    const after = files.length ? fromFiles(next, files) : sorted(next);
    return this.write(b, { ...fields, ownerFields, ...after }, sessionId);
  }

  /**
   * Brings back a book of an export. If the list was made again it has another id: its Drive files tell it,
   * and it gets the corrections and marks it does not have. `taken`: the books of this import so far. Call it
   * inside a transaction.
   */
  restore(
    v: z.output<typeof ExportEbook>,
    sessionId: string | null,
    taken: Set<string>,
  ): 'created' | 'updated' | 'duplicate' {
    const byId = this.db.select().from(ebooks).where(eq(ebooks.id, v.id)).get();
    if (byId && !byId.deletedAt) {
      taken.add(byId.id);
      return 'duplicate';
    }
    const { corrections, files, ...book } = v;
    const corrected = Object.keys(corrections) as EbookField[];

    const there = this.bookWith(files, taken);
    if (there) {
      taken.add(there.id);
      const own = corrected.filter((k) => !there.ownerFields.includes(k));
      const fields = {
        ...Object.fromEntries(own.map((k) => [k, corrections[k]])),
        ...(v.favorite && { favorite: true }),
        ...(v.hidden && { hidden: true }),
        ...(!there.notes && { notes: v.notes }),
      };
      return this.correct(there, fields, own, [], sessionId) ? 'updated' : 'duplicate';
    }

    // The id of a deleted book is not used again.
    const id = byId ? uuidv7() : v.id;
    taken.add(id);
    const rows = files.map((f): FileRow => {
      const { format, kind } = formatOf(f.name)!;
      const unknown = { sha256: null, readerCoverId: null, readerCoverMark: null };
      return { ...f, ...unknown, format, kind, ebookId: id, absentSince: null, goneAt: null };
    });
    const said = { ...describe(rows), ...corrections, ownerFields: corrected.sort() };
    const row = { ...book, ...sorted(said), id, version: 1, deletedAt: null, missingSince: null };
    const full: EbookRow = { ...row, formats: formatsOf(rows), folderPath: shownFolder(rows) };
    this.db.insert(ebooks).values(full).run();
    for (const r of rows) this.db.insert(ebookFiles).values(r).run();
    recordChange(this.db, 'ebook', id, 'create', 1, full, this.now().toISOString(), sessionId);
    return 'created';
  }

  /**
   * The book that has one of these files, by its id in Drive or by its content. The folder may have the same
   * content twice, as two books: a book already taken is not found by its content.
   */
  private bookWith(files: { id: string; md5: string | null }[], taken: Set<string>): EbookRow | undefined {
    const md5 = files.flatMap((f) => f.md5 ?? []);
    const ids = files.map((f) => f.id);
    const content = and(inArray(ebookFiles.md5, md5), notInArray(ebooks.id, [...taken]));
    for (const same of [inArray(ebookFiles.id, ids), content]) {
      const found = this.db
        .select({ book: ebooks })
        .from(ebookFiles)
        .innerJoin(ebooks, eq(ebookFiles.ebookId, ebooks.id))
        .where(and(same, isNull(ebooks.deletedAt)))
        .get();
      if (found) return found.book;
    }
    return undefined;
  }

  /** Fields the owner changed from another session after a version of the book. */
  private correctedSince(id: string, version: number, sessionId: string | null): Set<string> {
    const rows = this.db
      .select({ fields: changeLog.fields })
      .from(changeLog)
      .where(
        and(
          eq(changeLog.entity, 'ebook'),
          eq(changeLog.entityId, id),
          gt(changeLog.version, version),
          isNotNull(changeLog.sessionId),
          sessionId ? ne(changeLog.sessionId, sessionId) : undefined,
        ),
      )
      .all();
    return new Set(rows.flatMap((r) => Object.keys(r.fields)));
  }

  // ---------- The list ----------

  private visible(): EbookRow[] {
    return visibleEbooks(this.db);
  }

  /** Filtered in memory: a personal list is a few thousand short rows. */
  list(q: z.output<typeof EbookQuery>): EbookPage {
    const terms = fold(q.q).match(/[\p{L}\p{N}]+/gu) ?? [];
    const author = q.author && fold(q.author);
    const books = this.visible();
    // Most libraries have no ebooks, and every book page asks here.
    if (!books.length) return { items: [], total: 0 };
    const paper = this.paper();
    const items = books.filter((b) => {
      if (b.hidden !== q.hidden) return false;
      if (q.favorite !== undefined && b.favorite !== q.favorite) return false;
      if (q.kind && !b.formats.some((f) => f.kind === q.kind)) return false;
      if (author && !b.authors.some((a) => fold(a) === author)) return false;
      if (q.work && !paper(b).includes(q.work)) return false;
      const words = terms.length
        ? (fold([b.title, b.subtitle, b.series, ...b.authors].join(' ')).match(/[\p{L}\p{N}]+/gu) ?? [])
        : [];
      return terms.every((t) => words.some((w) => w.startsWith(t)));
    });
    const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    items.sort(
      (a, b) =>
        (q.sort === 'author' ? cmp(a.sortAuthor, b.sortAuthor) : 0) ||
        (q.sort === 'added' ? cmp(b.addedAt, a.addedAt) : 0) ||
        cmp(a.sortTitle, b.sortTitle) ||
        cmp(a.id, b.id),
    );
    const page = items.slice(q.offset, q.offset + q.limit);
    return { items: page.map((b) => toDTO(b, paper(b))), total: items.length };
  }

  private row(id: string): EbookRow {
    const b = this.db.select().from(ebooks).where(eq(ebooks.id, id)).get();
    if (!b || b.deletedAt || b.missingSince) throw notFound();
    return b;
  }

  get(id: string): EbookDTO {
    const b = this.row(id);
    return toDTO(b, this.paper()(b));
  }

  facets(hidden = false): EbookFacets {
    const all = this.visible();
    const books = all.filter((b) => b.hidden === hidden);
    const authors = new Map<string, { name: string; count: number }>();
    for (const name of books.flatMap((b) => b.authors)) {
      const a = authors.get(fold(name));
      if (a) a.count++;
      else authors.set(fold(name), { name, count: 1 });
    }
    return {
      kinds: countKinds(books),
      authors: [...authors.values()].sort((a, b) =>
        authorSortKey([a.name]) < authorSortKey([b.name]) ? -1 : 1,
      ),
      favorites: books.filter((b) => b.favorite).length,
      hidden: all.filter((b) => b.hidden).length,
    };
  }
}

/** The books that are in the folder, the hidden ones too. */
export const visibleEbooks = (db: Db): EbookRow[] =>
  db
    .select()
    .from(ebooks)
    .where(and(isNull(ebooks.deletedAt), isNull(ebooks.missingSince)))
    .all();

/** The kinds there are, with how many books have each. */
export const countKinds = (books: Pick<EbookRow, 'formats'>[]) =>
  EBOOK_KINDS.map((kind) => ({
    kind,
    count: books.filter((b) => b.formats.some((f) => f.kind === kind)).length,
  })).filter((k) => k.count);

/** Without the opening "¿", "«"… that would sort before the letters. */
const sortTitle = (title: string) => fold(title).replace(/^[^\p{L}\p{N}]+/u, '') || fold(title);

/** The data of a book with the texts it is sorted by. */
const sorted = <T extends Pick<EbookFields, 'title' | 'authors'>>(b: T) => ({
  ...b,
  sortTitle: sortTitle(b.title),
  sortAuthor: authorSortKey(b.authors),
});

/** What the files say, except in the fields the owner corrected. */
function fromFiles(b: EbookRow, files: FileRow[]) {
  const data = describe(files);
  const own = Object.fromEntries(b.ownerFields.map((k) => [k, b[k]])) as Partial<EbookFields>;
  return { ...sorted({ ...data, ...own }), formats: formatsOf(files), folderPath: shownFolder(files) };
}

const shownFolder = (files: FileRow[]) =>
  [...files].sort((x, y) => (x.absentSince ? 1 : 0) - (y.absentSince ? 1 : 0))[0]!.folderPath;

/** Same content: what was read from one is true for the other. */
const sameContent = (a: RemoteFile | FileRow, b: RemoteFile | FileRow) =>
  a.md5 && b.md5 ? a.md5 === b.md5 : a.size === b.size && a.modifiedTime === b.modifiedTime;

/** What is known of a file from an earlier look; what an older version said is kept until it is read again. */
function readBefore(f: Found, before: FileRow | undefined): ReadResult {
  const { data = null, coverAssetId = null } = before ?? {};
  if (!isReadable(f.format)) return { readState: 'done', data: null, coverAssetId: null };
  return { data, coverAssetId, readState: before && sameContent(before, f) ? before.readState : 'pending' };
}

/** The cover chosen in OpenReader is of the exact file: another content is another book there. */
function readerCoverBefore(f: Found, before: FileRow | undefined) {
  const { readerCoverId = null, readerCoverMark = null } =
    f.sha256 && before?.sha256 === f.sha256 ? before : {};
  return { readerCoverId, readerCoverMark };
}

const toDTO = (b: EbookRow, paper: string[]): EbookDTO => ({
  id: b.id,
  title: b.title,
  subtitle: b.subtitle,
  authors: b.authors,
  series: b.series,
  seriesIndex: b.seriesIndex,
  language: b.language,
  publisher: b.publisher,
  publishedYear: b.publishedYear,
  isbn13: b.isbn13,
  coverAssetId: b.coverAssetId,
  ownerFields: b.ownerFields,
  favorite: b.favorite,
  hidden: b.hidden,
  notes: b.notes,
  formats: b.formats,
  folderPath: b.folderPath,
  addedAt: b.addedAt,
  paper: paper[0] ?? null,
});

function formatsOf(files: FileRow[]): EbookFormat[] {
  return files
    .map((f) => ({ format: f.format, kind: f.kind, size: f.size, files: 1, link: f.link }))
    .sort(
      (a, b) => EBOOK_KINDS.indexOf(a.kind) - EBOOK_KINDS.indexOf(b.kind) || (a.format < b.format ? -1 : 1),
    );
}

const equal = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Same values, whatever the order of the keys. */
function same<T extends object>(a: T | undefined, b: T): boolean {
  if (!a) return false;
  return (Object.keys(b) as (keyof T)[]).every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
}
