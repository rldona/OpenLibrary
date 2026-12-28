/** What a file of the folder says about itself and its cover, reading as little of it as possible. */
import sharp from 'sharp';
import type { AssetService } from '../assets/service.js';
import { DriveError } from '../drive/client.js';
import { HttpError } from '../errors.js';
import type { EbooksDrive } from './drive.js';
import { BadFileError, readEpub, type FileData } from './epub.js';

export type ReadState = 'pending' | 'done' | 'failed';
export type ReadResult = { readState: ReadState; data: FileData | null; coverAssetId: string | null };

/** Formats with something to read: data and cover in an EPUB, the first page of a PDF. */
export const isReadable = (format: string) => format === 'epub' || format === 'pdf';

/** Answers of Google about this file alone; any other failure affects them all. */
const FILE_ERRORS = new Set<unknown>([400, 403, 404, 416, 'no range', 'too large']);
export const aboutTheFile = (e: DriveError) =>
  e.key === 'errors.ebooksFolderUnreachable' ||
  (e.key === 'errors.driveFailed' && FILE_ERRORS.has(e.params.status));

/** A page without anything on it is worse than the generated cover. */
async function isBlank(picture: Buffer): Promise<boolean> {
  const { channels } = await sharp(picture).flatten({ background: '#fff' }).stats();
  return channels.every((c) => c.stdev < 3);
}

/** Fails only when it is worth trying again later. */
export async function readFile(
  drive: EbooksDrive,
  assets: AssetService,
  file: { id: string; format: string; size: number },
): Promise<ReadResult> {
  try {
    const { data, cover } =
      file.format === 'epub'
        ? await readEpub((start, end) => drive.range(file.id, start, end), file.size)
        : { data: null, cover: await drive.thumbnail(file.id) };
    return { readState: 'done', data, coverAssetId: cover && (await storePicture(assets, cover)) };
  } catch (e) {
    if (e instanceof BadFileError || (e instanceof DriveError && aboutTheFile(e)))
      return { readState: 'failed', data: null, coverAssetId: null };
    throw e;
  }
}

/** Keeps the picture as any other cover, re-encoded; null if it is broken or blank. */
export async function storePicture(assets: AssetService, picture: Buffer): Promise<string | null> {
  if (await isBlank(picture).catch(() => true)) return null;
  try {
    return (await assets.store(picture, 'import')).id;
  } catch (e) {
    if (e instanceof HttpError) return null;
    throw e;
  }
}
