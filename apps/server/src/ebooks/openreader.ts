/**
 * The covers the owner chooses in OpenReader, their reading app. It never touches the books: it keeps what
 * is common to all its users in a folder of its own in Drive ("OpenReader/Común"), recognised by a public
 * mark, with
 *  - `biblioteca.json`: its books by the SHA-256 of their file, and whether each has a cover of its own;
 *  - `libro-<sha256>.json`: that cover, as base64.
 * The rest of the folder (book data, the list of users) is not kept or logged.
 */
import { z } from 'zod';
import { DriveError } from '../drive/client.js';
import type { EbooksDrive, StoredFile } from './drive.js';

const MAIN = 'biblioteca.json';
const MAX_MAIN = 64 * 1024 * 1024;
const MAX_COVER = 24 * 1024 * 1024;

const Main = z.object({
  version: z.literal(1),
  books: z.record(z.string(), z.object({ ownCover: z.boolean().nullish() })),
});
const Extras = z.object({ cover: z.string().nullish() });

/** Changes whenever the file does. */
export const markOf = (f: StoredFile) => f.md5Checksum ?? `${f.id} ${f.modifiedTime}`;

/** What a file holds, or null if it is not what it should be. */
function parsed<T>(schema: z.ZodType<T>, file: Buffer): T | null {
  try {
    return schema.safeParse(JSON.parse(file.toString('utf8'))).data ?? null;
  } catch {
    return null;
  }
}

export type OpenReader = {
  /** Same mark, same covers: the index is written last. */
  mark: string;
  /**
   * The books it knows, by SHA-256, with the file of the cover chosen for each; null is the book's own.
   * One whose file is not there (Google may not show it yet) is left out.
   */
  covers: () => Promise<Map<string, StoredFile | null>>;
};

/** OpenReader's folder, or null if it is not shared with the server or has nothing in it. */
export async function findOpenReader(drive: EbooksDrive): Promise<OpenReader | null> {
  const files = new Map<string, StoredFile>();
  // Two installations may have written the same file twice: the latest one counts.
  for (const f of await drive.openReaderFiles()) {
    const other = files.get(f.name);
    if (!other || f.modifiedTime > other.modifiedTime) files.set(f.name, f);
  }
  const main = files.get(MAIN);
  if (!main) return null;
  return {
    mark: markOf(main),
    covers: async () => {
      const index = parsed(Main, await drive.whole(main.id, MAX_MAIN));
      if (!index) throw new DriveError('errors.driveFailed', { status: 'unknown OpenReader format' });
      return new Map(
        Object.entries(index.books).flatMap(([sha256, b]): [string, StoredFile | null][] => {
          if (!b.ownCover) return [[sha256, null]];
          const file = files.get(`libro-${sha256}.json`);
          return file ? [[sha256, file]] : [];
        }),
      );
    },
  };
}

/** The picture in one of its files; null if there is none, as when the owner removed the cover. */
export async function readCover(drive: EbooksDrive, file: StoredFile): Promise<Buffer | null> {
  const cover = parsed(Extras, await drive.whole(file.id, MAX_COVER))?.cover;
  return cover ? Buffer.from(cover, 'base64') : null;
}
