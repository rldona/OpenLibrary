/**
 * Read-only access to the ebooks folder with a Google service account: it sees only what the owner has
 * shared with its address.
 */
import { sign } from 'node:crypto';
import type { ServiceAccount } from '../config.js';
import { API, DriveError, DriveRest, FOLDER_MIME, q, tokenRequest, TOKEN_URL } from '../drive/client.js';
import type { Fetch } from '../lookup/providers.js';

const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';
/** Folders asked for in one request; Google limits the length of the query. */
const PARENTS_PER_QUERY = 40;
const THUMBNAIL_SIDE = 1200;
const MAX_THUMBNAIL = 15 * 1024 * 1024;
const RETRY_WAITS_MS = [1_000, 2_000, 4_000, 8_000, 16_000];
/** The property that marks the folders of OpenReader, the owner's reading app (openreader.ts). */
const OPENREADER = 'openreader';
const RATE_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'backendError']);

export type RemoteFile = {
  id: string;
  name: string;
  folderId: string;
  folderPath: string;
  size: number;
  md5: string | null;
  sha256: string | null;
  link: string | null;
  createdTime: string;
  modifiedTime: string;
};
/** A file of OpenReader's folder. */
export type StoredFile = Pick<Item, 'id' | 'name' | 'modifiedTime' | 'md5Checksum'>;
type Item = {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  md5Checksum?: string;
  sha256Checksum?: string;
  createdTime: string;
  modifiedTime: string;
  parents?: string[];
  webViewLink?: string;
  properties?: Record<string, string>;
};

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref());
const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

export class EbooksDrive extends DriveRest {
  constructor(
    fetchImpl: Fetch,
    private readonly account: ServiceAccount,
    now?: () => Date,
    private readonly sleep: (ms: number) => Promise<void> = wait,
  ) {
    super(fetchImpl, now);
  }

  protected requestToken() {
    const iat = Math.floor(this.now().getTime() / 1000);
    const claims = { iss: this.account.email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 };
    const body = `${part({ alg: 'RS256', typ: 'JWT' })}.${part(claims)}`;
    const signature = sign('RSA-SHA256', Buffer.from(body), this.account.key).toString('base64url');
    return tokenRequest(this.fetchImpl, {
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${body}.${signature}`,
    }).catch((e: unknown) => {
      throw e instanceof DriveError && e.reconnect ? this.unauthorized() : e;
    });
  }

  protected override unauthorized() {
    return new DriveError('errors.ebooksKeyRejected', {}, true);
  }

  private async get<T>(path: string, params: Record<string, string>): Promise<T> {
    return (await (await this.fetched(`${API}/${path}?${new URLSearchParams(params)}`)).json()) as T;
  }

  /** GET with increasing waits when Google is busy, asks to slow down or cannot be reached. */
  private async fetched(url: string, headers: Record<string, string> = {}): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const waitMs = RETRY_WAITS_MS[attempt];
      let error: DriveError;
      try {
        const res = await this.api(url, { headers });
        if (res.ok) return res;
        if (res.status === 404) throw this.unreachable();
        error = new DriveError('errors.driveFailed', { status: res.status });
        if (!(await busy(res))) throw error;
        // Google also says "slow down" with a 403, which otherwise means "not allowed".
        error = new DriveError('errors.driveFailed', { status: res.status === 403 ? 429 : res.status });
      } catch (e) {
        if (!(e instanceof DriveError) || e.key !== 'errors.driveUnreachable') throw e;
        error = e;
      }
      if (waitMs === undefined) throw error;
      await this.sleep(waitMs);
    }
  }

  /** Part of a file: bytes from `start` up to, not including, `end`. */
  async range(id: string, start: number, end: number): Promise<Buffer> {
    const url = `${API}/files/${encodeURIComponent(id)}?alt=media`;
    const res = await this.fetched(url, { range: `bytes=${start}-${end - 1}` });
    if (res.status !== 206) {
      // The whole file, perhaps hundreds of megabytes.
      await res.body?.cancel();
      throw new DriveError('errors.driveFailed', { status: 'no range' });
    }
    return body(res, end - start);
  }

  /** Google's picture of a file (a PDF's first page), or null if there is none. */
  async thumbnail(id: string): Promise<Buffer | null> {
    const { thumbnailLink } = await this.get<{ thumbnailLink?: string }>(`files/${encodeURIComponent(id)}`, {
      fields: 'thumbnailLink',
    });
    if (!thumbnailLink) return null;
    const url = new URL(thumbnailLink);
    // The token only goes to Google.
    if (url.protocol !== 'https:' || !/\.(googleusercontent|google)\.com$/.test(url.hostname)) return null;
    // "…=s220" is the size of the longest side.
    return body(await this.fetched(url.href.replace(/=s\d+$/, `=s${THUMBNAIL_SIDE}`)), MAX_THUMBNAIL);
  }

  private unreachable(): DriveError {
    return new DriveError('errors.ebooksFolderUnreachable', { email: this.account.email });
  }

  private async list(query: string): Promise<Item[]> {
    const out: Item[] = [];
    let pageToken = '';
    do {
      const page = await this.get<{ files: Item[]; nextPageToken?: string; incompleteSearch?: boolean }>(
        'files',
        {
          q: `${query} and trashed = false`,
          pageSize: '1000',
          fields:
            'nextPageToken,incompleteSearch,files(id,name,mimeType,size,md5Checksum,sha256Checksum,createdTime,modifiedTime,parents,webViewLink,properties)',
          ...(pageToken ? { pageToken } : {}),
        },
      );
      // Better no answer than half of one: what is missing would look deleted.
      if (page.incompleteSearch) throw new DriveError('errors.driveFailed', { status: 'incomplete' });
      out.push(...page.files);
      pageToken = page.nextPageToken ?? '';
    } while (pageToken);
    return out;
  }

  /** A small file, complete. */
  async whole(id: string, max: number): Promise<Buffer> {
    return body(await this.fetched(`${API}/files/${encodeURIComponent(id)}?alt=media`), max);
  }

  /** What OpenReader keeps for all its users, if that folder is shared too. Its name may change; its mark, no. */
  async openReaderFiles(): Promise<StoredFile[]> {
    const mark = `properties has { key='${OPENREADER}' and value='comun' }`;
    const folders = await this.list(`${mark} and mimeType = '${FOLDER_MIME}'`);
    if (!folders.length) return [];
    const parents = folders.map(({ id }) => `'${q(id)}' in parents`).join(' or ');
    return this.list(`(${parents}) and mimeType = 'application/json'`);
  }

  /** Folders shared with the account, without OpenReader's: there are no books in them. */
  async sharedFolders(): Promise<{ id: string; name: string }[]> {
    const items = await this.list(`sharedWithMe = true and mimeType = '${FOLDER_MIME}'`);
    return items.filter((f) => !f.properties?.[OPENREADER]).map(({ id, name }) => ({ id, name }));
  }

  /** The folder, or an error if it is not there, not shared or not a folder. */
  async folder(id: string): Promise<{ id: string; name: string }> {
    const f = await this.get<{ id: string; name: string; mimeType: string; trashed?: boolean }>(
      `files/${encodeURIComponent(id)}`,
      { fields: 'id,name,mimeType,trashed' },
    );
    if (f.trashed) throw this.unreachable();
    if (f.mimeType !== FOLDER_MIME) throw new DriveError('errors.ebooksBadLink');
    return { id: f.id, name: f.name };
  }

  /** Every file under a folder, level by level. Fails as a whole: never a partial answer. */
  async walk(rootId: string): Promise<RemoteFile[]> {
    const paths = new Map([[rootId, '']]);
    const files = new Map<string, RemoteFile>();
    let level = [rootId];
    while (level.length) {
      const next: string[] = [];
      for (let i = 0; i < level.length; i += PARENTS_PER_QUERY) {
        const parents = level.slice(i, i + PARENTS_PER_QUERY).map((id) => `'${q(id)}' in parents`);
        for (const item of await this.list(`(${parents.join(' or ')})`)) {
          const folderId = item.parents?.find((p) => paths.has(p)) ?? rootId;
          const folderPath = paths.get(folderId) ?? '';
          if (item.mimeType === FOLDER_MIME) {
            if (paths.has(item.id)) continue;
            paths.set(item.id, folderPath ? `${folderPath} / ${item.name}` : item.name);
            next.push(item.id);
          } else if (item.mimeType !== SHORTCUT_MIME) {
            files.set(item.id, {
              id: item.id,
              name: item.name,
              folderId,
              folderPath,
              size: Number(item.size ?? 0),
              md5: item.md5Checksum ?? null,
              sha256: item.sha256Checksum ?? null,
              link: item.webViewLink?.startsWith('https://') ? item.webViewLink : null,
              createdTime: item.createdTime,
              modifiedTime: item.modifiedTime,
            });
          }
        }
      }
      level = next;
    }
    return [...files.values()];
  }
}

/** The content of an answer, without going over `max` bytes. */
async function body(res: Response, max: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of res.body ?? []) {
      size += chunk.length;
      if (size > max) throw new DriveError('errors.driveFailed', { status: 'too large' });
      chunks.push(chunk);
    }
  } catch (e) {
    // Cut halfway.
    throw e instanceof DriveError ? e : new DriveError('errors.driveUnreachable');
  }
  return Buffer.concat(chunks);
}

/** Whether a failed answer is worth another try. */
async function busy(res: Response): Promise<boolean> {
  if (res.status === 429 || res.status >= 500) return true;
  if (res.status !== 403) return false;
  const body = (await res.json().catch(() => null)) as {
    error?: { errors?: { reason?: string }[] };
  } | null;
  return !!body?.error?.errors?.some((e) => RATE_REASONS.has(e.reason ?? ''));
}
