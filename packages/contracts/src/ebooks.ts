/** Ebooks: the electronic books found in a folder of the owner's Google Drive. */
import { z } from 'zod';
import { EditionFields, Id, patchOf, QueryFlag, WorkFields } from './catalog.js';
import { EBOOK_KINDS, EBOOK_SORTS, type EbookKind } from './constants.js';

export const EbookQuery = z.object({
  q: z.string().trim().max(200).optional(),
  kind: z.enum(EBOOK_KINDS).optional(),
  /** An author's name as the facets give it. */
  author: z.string().max(200).optional(),
  /** Only the favorites (`true`) or only the others. */
  favorite: QueryFlag.optional(),
  /** The hidden books, and only them, instead of the list. */
  hidden: QueryFlag.default(false),
  /** Only the ebooks that are also this work of the library. */
  work: Id.optional(),
  sort: z.enum(EBOOK_SORTS).default('title'),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
export type EbookQuery = z.input<typeof EbookQuery>;
export const EbookFacetsQuery = EbookQuery.pick({ hidden: true });

export type EbookFormat = {
  /** The file's extension: "epub", "m4b"… */
  format: string;
  kind: EbookKind;
  /** Bytes, all its files together. */
  size: number;
  files: number;
  /** Opens it in Google Drive. */
  link: string | null;
};
/** What the owner may correct; the rest of a book is what Drive has. */
export const EbookFields = z.object({
  ...WorkFields.pick({ title: true, subtitle: true, authors: true, series: true, seriesIndex: true }).shape,
  ...EditionFields.pick({
    publisher: true,
    publishedYear: true,
    language: true,
    isbn13: true,
    coverAssetId: true,
  }).shape,
});
export type EbookFields = z.infer<typeof EbookFields>;
export type EbookField = keyof EbookFields;
/** What only the owner says about a book: the files know nothing of it, so it is not a correction. */
export const EbookMarks = z.object({
  favorite: z.boolean().default(false),
  /** Out of the list: a file that is not a book, for example. It stays in Drive. */
  hidden: z.boolean().default(false),
  notes: z.string().trim().max(5000).default(''),
});
export type EbookMarks = z.infer<typeof EbookMarks>;
const EbookEditable = EbookFields.extend(EbookMarks.shape);
const useFile = z.array(z.enum(Object.keys(EbookFields.shape) as [EbookField, ...EbookField[]])).default([]);
/**
 * `fields`: corrections, which the files never overwrite again, and the owner's marks. `useFile`: fields that go back to what the
 * files say. Without `baseVersion` (the web, always online) the last correction wins.
 */
export const EbookPatch = z.object({
  baseVersion: z.number().int().min(1).optional(),
  fields: patchOf(EbookEditable).shape.fields.default({}),
  useFile,
});
/** The same from a device, which may have been offline (sync op `ebook.update`). */
export const EbookOpPatch = patchOf(EbookEditable).extend({ useFile });
export type EbookPatch = z.input<typeof EbookPatch>;

export type EbookDTO = EbookFields &
  EbookMarks & {
    id: string;
    /** Fields the owner corrected. */
    ownerFields: EbookField[];
    formats: EbookFormat[];
    /** Folders under the chosen one ("Novels / Le Guin"); empty at its top level. */
    folderPath: string;
    addedAt: string;
    /** The work of the library it also is, if any: a book on paper with a copy that is still there. */
    paper: string | null;
  };
export type EbookPage = { items: EbookDTO[]; total: number };
export type EbookFacets = {
  /** Of the list, or of the hidden books when they are asked for. */
  kinds: { kind: EbookKind; count: number }[];
  authors: { name: string; count: number }[];
  favorites: number;
  /** Hidden books, always. */
  hidden: number;
};

// ---------- The folder (web only) ----------
export type EbookSource = {
  /** The server has a service account key. */
  available: boolean;
  /** The address the folder has to be shared with. */
  email: string | null;
  folder: { name: string; link: string } | null;
  scanning: boolean;
  /** The folder is new and Google may still be showing only part of it. */
  settling: boolean;
  lastScanAt: string | null;
  /** The last look is old: worth another one. */
  stale: boolean;
  /** Already translated. */
  lastError: string | null;
  /** Files whose data and cover are still to be read. */
  unread: number;
  /** Books of the folder, the hidden ones too. */
  total: number;
  hidden: number;
  /** Books that vanished at once and wait for the owner's word before leaving the list. */
  pendingRemoval: number | null;
  /** The covers chosen in OpenReader, the owner's reading app; null if its folder is not shared. */
  openReader: {
    /** Books of the list that show one. */
    covers: number;
    /** When the last one arrived or left. */
    changedAt: string | null;
  } | null;
};
export type EbookFolders = { items: { id: string; name: string }[] };

/** The folder's link, or its id. */
export const EbookSourceInput = z.object({ folder: z.string().trim().min(1).max(500) });
export type EbookSourceInput = z.infer<typeof EbookSourceInput>;
export const EbookDisconnectQuery = z.object({ list: z.enum(['keep', 'delete']).default('keep') });
export const EbookRemovalAnswer = z.object({ action: z.enum(['remove', 'keep']) });
export type EbookRemovalAnswer = z.infer<typeof EbookRemovalAnswer>;
