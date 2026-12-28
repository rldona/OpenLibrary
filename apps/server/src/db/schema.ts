/**
 * Database schema (SQLite).
 * System and authentication (F0) + catalog: works, editions, copies, locations, covers and change log (F1).
 * Dates are ISO-8601 UTC text so they stay readable in backups and exports.
 */
import { sql } from 'drizzle-orm';
import { check, index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { EBOOK_KINDS, SYNC_ENTITIES, type EbookField, type EbookFormat } from '@openlibrary/contracts';
import type { FileData } from '../ebooks/epub.js';

/** System key/value pairs: data epoch, copy code sequence… */
export const meta = sqliteTable('meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

/** The library's single owner. */
export const owner = sqliteTable(
  'owner',
  {
    id: integer('id').primaryKey(),
    passwordHash: text('password_hash').notNull(),
    passwordChangedAt: text('password_changed_at').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [check('owner_singleton', sql`${t.id} = 1`)],
);

/**
 * Web sessions (cookie, expiring) and devices (long-lived, revocable bearer tokens).
 * Only the SHA-256 hash of the token is stored, never the token itself.
 */
export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    tokenHash: text('token_hash').notNull().unique(),
    kind: text('kind', { enum: ['web', 'device'] }).notNull(),
    name: text('name').notNull(),
    platform: text('platform').notNull(),
    userAgent: text('user_agent'),
    createdAt: text('created_at').notNull(),
    lastSeenAt: text('last_seen_at'),
    expiresAt: text('expires_at'),
    revokedAt: text('revoked_at'),
  },
  (t) => [index('sessions_kind_idx').on(t.kind)],
);

/** Failed login counters, per IP and global (brute-force protection). */
export const authFailures = sqliteTable('auth_failures', {
  key: text('key').primaryKey(),
  failures: integer('failures').notNull(),
  windowStart: text('window_start').notNull(),
  lockedUntil: text('locked_until'),
});

/** The owner's passkeys (WebAuthn credentials). The id is the credential id (base64url). */
export const passkeys = sqliteTable('passkeys', {
  id: text('id').primaryKey(),
  /** COSE public key, base64url. */
  publicKey: text('public_key').notNull(),
  counter: integer('counter').notNull(),
  /** JSON array of transports reported at registration. */
  transports: text('transports'),
  name: text('name').notNull(),
  backedUp: integer('backed_up', { mode: 'boolean' }).notNull(),
  createdAt: text('created_at').notNull(),
  lastUsedAt: text('last_used_at'),
});

/** Single-use recovery codes (password + code while passkeys exist). Only hashes are stored. */
export const recoveryCodes = sqliteTable('recovery_codes', {
  codeHash: text('code_hash').primaryKey(),
  createdAt: text('created_at').notNull(),
  usedAt: text('used_at'),
});

// ============================================================================
// Catalog (F1). Every syncable entity shares:
//   id (client UUIDv7), version (bumped by the server), created_at, updated_at, deleted_at (tombstone).
// Authors and subjects are JSON lists on the work: each field is atomic for field-level merging.
// ============================================================================
const syncCols = {
  id: text('id').primaryKey(),
  version: integer('version').notNull().default(1),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
};

export const works = sqliteTable(
  'works',
  {
    ...syncCols,
    title: text('title').notNull(),
    subtitle: text('subtitle'),
    authors: text('authors', { mode: 'json' })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    subjects: text('subjects', { mode: 'json' })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    description: text('description'),
    originalTitle: text('original_title'),
    originalLanguage: text('original_language'),
    series: text('series'),
    seriesIndex: real('series_index'),
    /** A favorite mark, shared with the web through the synced work record. */
    favorite: integer('favorite', { mode: 'boolean' }).notNull().default(false),
    /** Derived sort keys (no diacritics, lower case); not synced. */
    sortTitle: text('sort_title').notNull().default(''),
    sortAuthor: text('sort_author').notNull().default(''),
  },
  (t) => [index('works_sort_title_idx').on(t.sortTitle), index('works_sort_author_idx').on(t.sortAuthor)],
);

export const editions = sqliteTable(
  'editions',
  {
    ...syncCols,
    workId: text('work_id')
      .notNull()
      .references(() => works.id),
    title: text('title'),
    subtitle: text('subtitle'),
    publisher: text('publisher'),
    publishedYear: integer('published_year'),
    language: text('language'),
    pages: integer('pages'),
    format: text('format'),
    isbn13: text('isbn13'),
    coverAssetId: text('cover_asset_id'),
    metadataStatus: text('metadata_status', { enum: ['complete', 'provisional'] })
      .notNull()
      .default('complete'),
    metadataSource: text('metadata_source'),
  },
  (t) => [index('editions_work_idx').on(t.workId), index('editions_isbn13_idx').on(t.isbn13)],
);

export const copies = sqliteTable(
  'copies',
  {
    ...syncCols,
    editionId: text('edition_id')
      .notNull()
      .references(() => editions.id),
    /** Human-friendly code EJ-0001, assigned by the server. */
    code: text('code').notNull().unique(),
    locationId: text('location_id').references(() => locations.id),
    condition: text('condition', { enum: ['new', 'fine', 'good', 'used', 'fair', 'poor'] })
      .notNull()
      .default('good'),
    acquiredOn: text('acquired_on'),
    priceCents: integer('price_cents'),
    priceCurrency: text('price_currency').notNull().default('EUR'),
    notes: text('notes').notNull().default(''),
    status: text('status', { enum: ['active', 'retired'] })
      .notNull()
      .default('active'),
    retiredReason: text('retired_reason'),
    retiredOn: text('retired_on'),
  },
  (t) => [index('copies_edition_idx').on(t.editionId), index('copies_location_idx').on(t.locationId)],
);

export const locations = sqliteTable(
  'locations',
  {
    ...syncCols,
    parentId: text('parent_id'),
    name: text('name').notNull(),
    kind: text('kind', { enum: ['home', 'room', 'bookcase', 'shelf', 'box', 'other'] })
      .notNull()
      .default('other'),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [index('locations_parent_idx').on(t.parentId)],
);

/** Reading sessions (F4): one per time a copy is read; the work's status is derived from them. */
export const readingSessions = sqliteTable(
  'reading_sessions',
  {
    ...syncCols,
    copyId: text('copy_id')
      .notNull()
      .references(() => copies.id),
    status: text('status', { enum: ['pending', 'reading', 'read', 'abandoned'] }).notNull(),
    startedOn: text('started_on'),
    finishedOn: text('finished_on'),
    rating: real('rating'),
    notes: text('notes').notNull().default(''),
  },
  (t) => [index('reading_sessions_copy_idx').on(t.copyId)],
);

/** Wishlist (F4): books you want; never part of the collection (BR14). */
export const wishlistItems = sqliteTable(
  'wishlist_items',
  {
    ...syncCols,
    title: text('title').notNull(),
    authors: text('authors', { mode: 'json' })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    isbn13: text('isbn13'),
    workId: text('work_id'),
    priority: text('priority', { enum: ['low', 'normal', 'high'] })
      .notNull()
      .default('normal'),
    notes: text('notes').notNull().default(''),
    status: text('status', { enum: ['open', 'acquired', 'discarded'] })
      .notNull()
      .default('open'),
    acquiredCopyId: text('acquired_copy_id'),
    /** Cover proposed by a provider when the wish was looked up by ISBN; it goes to the book when bought. */
    coverAssetId: text('cover_asset_id'),
  },
  (t) => [index('wishlist_isbn_idx').on(t.isbn13)],
);

/** Quotes (F4): passages you keep from a work, optionally from a specific copy. */
export const quotes = sqliteTable(
  'quotes',
  {
    ...syncCols,
    workId: text('work_id')
      .notNull()
      .references(() => works.id),
    copyId: text('copy_id'),
    text: text('text').notNull(),
    page: integer('page'),
    note: text('note').notNull().default(''),
  },
  (t) => [index('quotes_work_idx').on(t.workId)],
);

/** Covers and other images, addressed by the SHA-256 of the original file. */
export const assets = sqliteTable('assets', {
  id: text('id').primaryKey(),
  mime: text('mime').notNull(),
  width: integer('width').notNull(),
  height: integer('height').notNull(),
  bytes: integer('bytes').notNull(),
  origin: text('origin', { enum: ['upload', 'provider', 'import'] }).notNull(),
  createdAt: text('created_at').notNull(),
});

/**
 * Change log: basis of sync (pull by `seq` cursor) and of field-level merging.
 * `fields` stores the new values of the modified fields.
 */
export const changeLog = sqliteTable(
  'change_log',
  {
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    entity: text('entity', {
      enum: SYNC_ENTITIES,
    }).notNull(),
    entityId: text('entity_id').notNull(),
    op: text('op', { enum: ['create', 'update', 'delete'] }).notNull(),
    version: integer('version').notNull(),
    fields: text('fields', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    sessionId: text('session_id'),
    at: text('at').notNull(),
  },
  (t) => [index('change_log_entity_idx').on(t.entity, t.entityId, t.version)],
);

/**
 * Operations pushed by devices (F3), kept with their result so a resent batch is idempotent:
 * the same `opId` returns the stored result instead of applying it again.
 */
export const appliedOps = sqliteTable('applied_ops', {
  opId: text('op_id').primaryKey(),
  sessionId: text('session_id'),
  type: text('type').notNull(),
  result: text('result', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  at: text('at').notNull(),
});

/** Cache of external provider lookups (not synced). */
export const lookupCache = sqliteTable('lookup_cache', {
  isbn13: text('isbn13').primaryKey(),
  payload: text('payload', { mode: 'json' }).notNull(),
  fetchedAt: text('fetched_at').notNull(),
});

/**
 * Electronic books, one per title: what the owner's Drive folder holds (docs/02-ebooks-design.md).
 */
export const ebooks = sqliteTable(
  'ebooks',
  {
    ...syncCols,
    title: text('title').notNull(),
    sortTitle: text('sort_title').notNull(),
    authors: text('authors', { mode: 'json' }).$type<string[]>().notNull(),
    sortAuthor: text('sort_author').notNull(),
    subtitle: text('subtitle'),
    series: text('series'),
    seriesIndex: real('series_index'),
    language: text('language'),
    publisher: text('publisher'),
    publishedYear: integer('published_year'),
    isbn13: text('isbn13'),
    coverAssetId: text('cover_asset_id').references(() => assets.id),
    /** Fields the owner corrected: the files do not change them. */
    ownerFields: text('owner_fields', { mode: 'json' })
      .$type<EbookField[]>()
      .notNull()
      .default(sql`'[]'`),
    /** The owner's marks: the files know nothing of them. */
    favorite: integer('favorite', { mode: 'boolean' }).notNull().default(false),
    hidden: integer('hidden', { mode: 'boolean' }).notNull().default(false),
    notes: text('notes').notNull().default(''),
    /** Derived from the book's files. */
    formats: text('formats', { mode: 'json' }).$type<EbookFormat[]>().notNull(),
    folderPath: text('folder_path').notNull(),
    /** When its first file was added to Drive. */
    addedAt: text('added_at').notNull(),
    /** None of its files is in the folder any more: hidden, and deleted after a while. */
    missingSince: text('missing_since'),
  },
  (t) => [index('ebooks_title_idx').on(t.sortTitle)],
);

/** The files behind each ebook, by their Drive id. Server only. */
export const ebookFiles = sqliteTable(
  'ebook_files',
  {
    id: text('id').primaryKey(),
    ebookId: text('ebook_id')
      .notNull()
      .references(() => ebooks.id),
    folderId: text('folder_id').notNull(),
    folderPath: text('folder_path').notNull(),
    name: text('name').notNull(),
    format: text('format').notNull(),
    kind: text('kind', { enum: EBOOK_KINDS }).notNull(),
    size: integer('size').notNull(),
    md5: text('md5'),
    /** Identifies the book in OpenReader. */
    sha256: text('sha256'),
    link: text('link'),
    createdTime: text('created_time').notNull(),
    modifiedTime: text('modified_time').notNull(),
    /** Whether its data and cover were read; `failed` files are not tried again until they change. */
    readState: text('read_state', { enum: ['pending', 'done', 'failed'] })
      .notNull()
      .default('pending'),
    /** What the file says about itself. */
    data: text('data', { mode: 'json' }).$type<FileData>(),
    coverAssetId: text('cover_asset_id').references(() => assets.id),
    /** The cover the owner chose for it in OpenReader, and the version of OpenReader's file it was in. */
    readerCoverId: text('reader_cover_id').references(() => assets.id),
    readerCoverMark: text('reader_cover_mark'),
    /** First complete scan that did not find it. */
    absentSince: text('absent_since'),
    /** A later scan did not find it either: it no longer counts for its book. */
    goneAt: text('gone_at'),
  },
  (t) => [index('ebook_files_ebook_idx').on(t.ebookId)],
);
