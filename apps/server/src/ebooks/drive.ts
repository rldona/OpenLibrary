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
const RETRY_WAITS_MS = [1_000, 2_000, 4_000, 8_000, 16_000];
const RATE_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'backendError']);

export type RemoteFile = {
  id: string;
  name: string;
  folderId: string;
  folderPath: string;
  size: number;
  md5: string | null;
  link: string | null;
  createdTime: string;
  modifiedTime: string;
};
type Item = {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  md5Checksum?: string;
  createdTime: string;
  modifiedTime: string;
  parents?: string[];
  webViewLink?: string;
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

  /** GET with increasing waits when Google is busy, asks to slow down or cannot be reached. */
  private async get<T>(path: string, params: Record<string, string>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const waitMs = RETRY_WAITS_MS[attempt];
      let error: DriveError;
      try {
        const res = await this.api(`${API}/${path}?${new URLSearchParams(params)}`);
        if (res.ok) return (await res.json()) as T;
        if (res.status === 404) throw this.unreachable();
        error = new DriveError('errors.driveFailed', { status: res.status });
        if (!(await busy(res))) throw error;
      } catch (e) {
        if (!(e instanceof DriveError) || e.key !== 'errors.driveUnreachable') throw e;
        error = e;
      }
      if (waitMs === undefined) throw error;
      await this.sleep(waitMs);
    }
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
            'nextPageToken,incompleteSearch,files(id,name,mimeType,size,md5Checksum,createdTime,modifiedTime,parents,webViewLink)',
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

  /** Folders shared with the account. */
  async sharedFolders(): Promise<{ id: string; name: string }[]> {
    const items = await this.list(`sharedWithMe = true and mimeType = '${FOLDER_MIME}'`);
    return items.map(({ id, name }) => ({ id, name }));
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

/** Whether a failed answer is worth another try. */
async function busy(res: Response): Promise<boolean> {
  if (res.status === 429 || res.status >= 500) return true;
  if (res.status !== 403) return false;
  const body = (await res.json().catch(() => null)) as {
    error?: { errors?: { reason?: string }[] };
  } | null;
  return !!body?.error?.errors?.some((e) => RATE_REASONS.has(e.reason ?? ''));
}
