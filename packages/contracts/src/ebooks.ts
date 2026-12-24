/** Ebooks: the electronic books found in a folder of the owner's Google Drive. */
import { z } from 'zod';
import { EBOOK_KINDS, EBOOK_SORTS, type EbookKind } from './constants.js';

export const EbookQuery = z.object({
  q: z.string().trim().max(200).optional(),
  kind: z.enum(EBOOK_KINDS).optional(),
  /** An author's name as the facets give it. */
  author: z.string().max(200).optional(),
  sort: z.enum(EBOOK_SORTS).default('title'),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
export type EbookQuery = z.input<typeof EbookQuery>;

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
export type EbookDTO = {
  id: string;
  title: string;
  authors: string[];
  formats: EbookFormat[];
  /** Folders under the chosen one ("Novels / Le Guin"); empty at its top level. */
  folderPath: string;
  addedAt: string;
};
export type EbookPage = { items: EbookDTO[]; total: number };
export type EbookFacets = {
  kinds: { kind: EbookKind; count: number }[];
  authors: { name: string; count: number }[];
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
  /** Books in the list. */
  total: number;
  /** Books that vanished at once and wait for the owner's word before leaving the list. */
  pendingRemoval: number | null;
};
export type EbookFolders = { items: { id: string; name: string }[] };

/** The folder's link, or its id. */
export const EbookSourceInput = z.object({ folder: z.string().trim().min(1).max(500) });
export type EbookSourceInput = z.infer<typeof EbookSourceInput>;
export const EbookDisconnectQuery = z.object({ list: z.enum(['keep', 'delete']).default('keep') });
export const EbookRemovalAnswer = z.object({ action: z.enum(['remove', 'keep']) });
export type EbookRemovalAnswer = z.infer<typeof EbookRemovalAnswer>;
