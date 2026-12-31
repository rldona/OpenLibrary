/**
 * Covers: stored as DATA_DIR/assets/<aa>/<sha256>.jpg (normalised, max 1600 px)
 * and <sha256>.thumb.jpg (400 px wide). The id is the SHA-256 of the received file,
 * so uploading the same image twice does not duplicate anything (idempotent).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp, { type Metadata, type Sharp } from 'sharp';
import { eq } from 'drizzle-orm';
import { SHA256_RE, type AssetDTO } from '@openlibrary/contracts';
import type { Db } from '../db/client.js';
import { assets } from '../db/schema.js';
import { badRequest, HttpError } from '../errors.js';
import type { Fetch } from '../lookup/providers.js';

export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

/** Covers are only downloaded from known providers (prevents the server from making arbitrary requests). */
const ALLOWED_HOSTS = [
  /^covers\.openlibrary\.org$/,
  /(^|\.)archive\.org$/,
  /^books\.google\.com$/,
  /(^|\.)googleusercontent\.com$/,
  /^books\.googleapis\.com$/,
  /^is\d+-ssl\.mzstatic\.com$/, // Apple Books
];
/** Photos and scans. Anything else sharp can open (SVG, PDF) is a document, with a parser of its own to attack. */
const PICTURES = new Set(['jpeg', 'png', 'webp', 'gif', 'tiff', 'heif', 'avif']);
/** By its first bytes, so the parser of an SVG never runs: those start with text. */
const looksLikeText = (b: Buffer) =>
  /^(\xef\xbb\xbf|\xff\xfe|\xfe\xff)?[\s\0]*</.test(b.toString('latin1', 0, 256));
async function pictureMeta(img: Sharp, buf: Buffer): Promise<Metadata> {
  if (looksLikeText(buf)) throw new Error('not a picture');
  const meta = await img.metadata();
  if (!PICTURES.has(meta.format)) throw new Error('not a picture');
  return meta;
}

const hostAllowed = (u: URL) => u.protocol === 'https:' && ALLOWED_HOSTS.some((re) => re.test(u.hostname));

export class AssetService {
  constructor(
    private readonly db: Db,
    private readonly dir: string,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  /**
   * Path of a stored cover. The id comes from requests, so it is checked before it touches the file
   * system: only a SHA-256 in hex is accepted (no `..`, separators, absolute paths or NUL bytes), and
   * the resolved path must stay inside the assets directory.
   */
  pathOf(id: string, size: 'full' | 'thumb'): string {
    if (id.includes('\0') || id.includes('..') || path.isAbsolute(id) || !SHA256_RE.test(id)) {
      throw badRequest('validation.invalidAssetId');
    }
    const base = path.resolve(this.dir);
    const file = path.resolve(base, id.slice(0, 2), `${id}${size === 'thumb' ? '.thumb' : ''}.jpg`);
    if (!file.startsWith(base + path.sep)) throw badRequest('validation.invalidAssetId');
    return file;
  }

  get(id: string) {
    return this.db.select().from(assets).where(eq(assets.id, id)).get();
  }

  async store(buf: Buffer, origin: 'upload' | 'provider' | 'import'): Promise<AssetDTO> {
    if (!buf.length) throw badRequest('errors.imageEmpty');
    const id = createHash('sha256').update(buf).digest('hex');
    const existing = this.get(id);
    if (existing && fs.existsSync(this.pathOf(id, 'full'))) return toDto(existing);

    let img: Sharp;
    let meta: Metadata;
    try {
      img = sharp(buf, { failOn: 'error' }).rotate(); // honours the EXIF orientation of phone photos
      meta = await pictureMeta(img, buf);
    } catch {
      throw badRequest('errors.imageInvalid');
    }
    if (!meta.width || !meta.height) throw badRequest('errors.imageDims');
    // 1×1 px images are how some providers say "no cover".
    if (meta.width < 20 || meta.height < 20) throw badRequest('errors.imageTooSmall');

    fs.mkdirSync(path.dirname(this.pathOf(id, 'full')), { recursive: true });
    const full = await img
      .clone()
      .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    await img
      .clone()
      .resize({ width: 400, withoutEnlargement: true })
      .jpeg({ quality: 78, mozjpeg: true })
      .toFile(this.pathOf(id, 'thumb'));
    fs.writeFileSync(this.pathOf(id, 'full'), full.data);

    const row = {
      id,
      mime: 'image/jpeg',
      width: full.info.width,
      height: full.info.height,
      bytes: full.data.length,
      origin,
      createdAt: new Date().toISOString(),
    };
    this.db.insert(assets).values(row).onConflictDoNothing().run();
    return toDto(row);
  }

  /**
   * A cover from an export, kept under its original id (an export carries the stored JPEG, whose hash is
   * not the id). Returns the row to insert, or null if the file is not a usable image. With `write: false`
   * (dry run) it only checks the image.
   */
  async importFile(id: string, buf: Buffer, write: boolean): Promise<typeof assets.$inferInsert | null> {
    let meta: Metadata;
    try {
      meta = await pictureMeta(sharp(buf, { failOn: 'error' }), buf);
    } catch {
      return null;
    }
    if (!meta.width || !meta.height || meta.width < 20 || meta.height < 20) return null;
    let out = { data: buf, width: meta.width, height: meta.height };
    if (write) {
      const img = sharp(buf).rotate();
      if (meta.format !== 'jpeg' || meta.width > 1600 || meta.height > 1600) {
        const r = await img
          .clone()
          .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 85, mozjpeg: true })
          .toBuffer({ resolveWithObject: true });
        out = { data: r.data, width: r.info.width, height: r.info.height };
      }
      fs.mkdirSync(path.dirname(this.pathOf(id, 'full')), { recursive: true });
      await img
        .clone()
        .resize({ width: 400, withoutEnlargement: true })
        .jpeg({ quality: 78, mozjpeg: true })
        .toFile(this.pathOf(id, 'thumb'));
      fs.writeFileSync(this.pathOf(id, 'full'), out.data);
    }
    return {
      id,
      mime: 'image/jpeg',
      width: out.width,
      height: out.height,
      bytes: out.data.length,
      origin: 'import',
      createdAt: new Date().toISOString(),
    };
  }

  /** Copies a cover proposed by a provider, in the largest size there is of that same picture. */
  async fetchFromProvider(rawUrl: string): Promise<AssetDTO> {
    const buf = await this.download(rawUrl);
    const larger = largerGoogleCover(rawUrl);
    if (larger) {
      try {
        const big = await this.download(larger);
        if (await samePicture(buf, big)) return await this.store(big, 'provider');
      } catch {
        // The one that was asked for is still good.
      }
    }
    return this.store(buf, 'provider');
  }

  /** Downloads an image following redirects only to allowed hosts. */
  private async download(rawUrl: string): Promise<Buffer> {
    let url = new URL(rawUrl);
    for (let hop = 0; hop < 4; hop++) {
      if (!hostAllowed(url)) throw badRequest('errors.hostNotAllowed', { host: url.hostname });
      const res = await this.fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        url = new URL(res.headers.get('location')!, url);
        continue;
      }
      if (res.status === 404) throw new HttpError(404, 'no-cover', 'errors.noCover');
      if (!res.ok) throw new HttpError(502, 'provider-error', 'errors.providerError', { status: res.status });
      const len = Number(res.headers.get('content-length') ?? 0);
      if (len > MAX_UPLOAD_BYTES) throw badRequest('errors.imageTooLarge');
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_UPLOAD_BYTES) throw badRequest('errors.imageTooLarge');
      return buf;
    }
    throw new HttpError(502, 'provider-error', 'errors.tooManyRedirects');
  }
}

/**
 * Google Books proposes a 128 px thumbnail (`zoom=1`); the same address with `fife` gives up to that size.
 * Null when it is not one of those thumbnails or a size was already asked for.
 */
function largerGoogleCover(rawUrl: string): string | null {
  const url = new URL(rawUrl);
  if (url.hostname !== 'books.google.com' || !url.pathname.endsWith('/content')) return null;
  if (url.searchParams.get('zoom') !== '1' || url.searchParams.has('fife')) return null;
  url.searchParams.set('fife', 'w800-h1200');
  return url.toString();
}

/** Mean difference per channel (0–255) up to which two sizes of a cover are taken as the same picture. */
const SAME_PICTURE = 16;

/**
 * Whether two images show the same thing at different sizes. The large version Google has is sometimes
 * another picture (a scan of the title page, or a placeholder), and the user accepted the small one.
 */
async function samePicture(a: Buffer, b: Buffer): Promise<boolean> {
  const tiny = (buf: Buffer) =>
    sharp(buf).flatten().toColourspace('srgb').removeAlpha().resize(16, 24, { fit: 'fill' }).raw().toBuffer();
  const [x, y] = await Promise.all([tiny(a), tiny(b)]);
  if (x.length !== y.length) return false;
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += Math.abs(x[i]! - y[i]!);
  return sum / x.length <= SAME_PICTURE;
}

const toDto = (r: typeof assets.$inferSelect | AssetDTO): AssetDTO => ({
  id: r.id,
  mime: r.mime,
  width: r.width,
  height: r.height,
  bytes: r.bytes,
});
