/**
 * Ebooks, phase E0 (docs/02-ebooks-design.md): checks what a service account can read in a shared Drive
 * folder. Read-only: apart from asking for the token it only sends GET requests, and it writes no files.
 *
 *   node apps/server/scripts/ebooks-trial.mjs <key.json> [folderId] [--since <changes token>]
 */
import { createSign } from 'node:crypto';
import fs from 'node:fs';
import { inflateRawSync } from 'node:zlib';

const API = 'https://www.googleapis.com/drive/v3';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FOLDER = 'application/vnd.google-apps.folder';
const SHORTCUT = 'application/vnd.google-apps.shortcut';
const PARENTS_PER_QUERY = 40;
const MAX_INFLATED = 4 * 1024 * 1024;
const KINDS = {
  ebook: ['epub', 'mobi', 'azw', 'azw3', 'kfx', 'fb2'],
  pdf: ['pdf', 'djvu'],
  audio: ['m4b', 'mp3', 'm4a', 'ogg', 'opus', 'flac'],
  comic: ['cbz', 'cbr'],
};

const args = process.argv.slice(2);
const sinceAt = args.indexOf('--since');
const since = sinceAt >= 0 ? args.splice(sinceAt, 2)[1] : null;
const [keyFile, folderArg] = args;
if (!keyFile) {
  console.error('Usage: node apps/server/scripts/ebooks-trial.mjs <key.json> [folderId] [--since <token>]');
  process.exit(1);
}

let token = '';
let requests = 0;

async function get(url, headers = {}) {
  requests++;
  const res = await fetch(url, {
    headers: { ...headers, authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res;
}
const getJson = async (path, params) => (await get(`${API}/${path}?${new URLSearchParams(params)}`)).json();

async function login() {
  const key = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
  if (key.type !== 'service_account') throw new Error('that file is not a service account key');
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: key.client_email,
    scope: 'https://www.googleapis.com/auth/drive.readonly',
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600,
  };
  const body = `${part({ alg: 'RS256', typ: 'JWT' })}.${part(claims)}`;
  const signature = createSign('RSA-SHA256').update(body).sign(key.private_key, 'base64url');
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${body}.${signature}`,
    }),
  });
  const data = await res.json();
  if (!data.access_token) throw new Error(`no token: ${data.error} ${data.error_description ?? ''}`);
  token = data.access_token;
  return key.client_email;
}

async function listAll(q) {
  const out = [];
  let pageToken;
  do {
    const page = await getJson('files', {
      q,
      pageSize: '1000',
      fields:
        'nextPageToken,incompleteSearch,files(id,name,mimeType,size,md5Checksum,modifiedTime,parents,webViewLink,thumbnailLink,capabilities(canEdit))',
      ...(pageToken ? { pageToken } : {}),
    });
    if (page.incompleteSearch) throw new Error('Google returned an incomplete list');
    out.push(...page.files);
    pageToken = page.nextPageToken;
  } while (pageToken);
  return out;
}

/** Every file under a folder, level by level, asking for several parents per request. */
async function walk(root) {
  const folders = new Map([[root.id, '']]);
  const files = [];
  let level = [root.id];
  let depth = 0;
  while (level.length) {
    const next = [];
    for (let i = 0; i < level.length; i += PARENTS_PER_QUERY) {
      const parents = level.slice(i, i + PARENTS_PER_QUERY).map((id) => `'${id}' in parents`);
      for (const f of await listAll(`(${parents.join(' or ')}) and trashed = false`)) {
        const parent = f.parents?.find((p) => folders.has(p));
        const path = `${folders.get(parent) ?? '?'}/${f.name}`;
        if (f.mimeType !== FOLDER) files.push({ ...f, path, parent });
        else if (!folders.has(f.id)) {
          folders.set(f.id, path);
          next.push(f.id);
        }
      }
    }
    if (next.length) depth++;
    level = next;
  }
  return { files, folders, depth };
}

const extensionOf = (name) => /\.([a-z0-9]{1,5})$/i.exec(name)?.[1].toLowerCase() ?? '(none)';
const kindOf = (f) =>
  f.mimeType === SHORTCUT
    ? undefined
    : Object.keys(KINDS).find((k) => KINDS[k].includes(extensionOf(f.name)));

/** Reads a zip kept in Drive through partial downloads. */
class RemoteZip {
  bytes = 0;
  constructor(file) {
    this.file = file;
    this.size = Number(file.size);
  }

  async range(start, end) {
    const last = Math.min(end, this.size) - 1;
    const res = await get(`${API}/files/${this.file.id}?alt=media`, { range: `bytes=${start}-${last}` });
    if (res.status !== 206) {
      await res.body?.cancel();
      throw new Error(`Google ignored the range (HTTP ${res.status})`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    this.bytes += buf.length;
    return buf;
  }

  async open() {
    const tailAt = Math.max(0, this.size - 65_557);
    const tail = await this.range(tailAt, this.size);
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (end < 0) throw new Error('not a zip');
    const length = tail.readUInt32LE(end + 12);
    const at = tail.readUInt32LE(end + 16);
    const index = at >= tailAt ? tail.subarray(at - tailAt) : await this.range(at, at + length);
    this.entries = new Map();
    for (let p = 0; p + 46 <= length && index.readUInt32LE(p) === 0x02014b50;) {
      const n = index.readUInt16LE(p + 28);
      this.entries.set(index.toString('utf8', p + 46, p + 46 + n), {
        method: index.readUInt16LE(p + 10),
        packed: index.readUInt32LE(p + 20),
        at: index.readUInt32LE(p + 42),
      });
      p += 46 + n + index.readUInt16LE(p + 30) + index.readUInt16LE(p + 32);
    }
  }

  async text(name) {
    const e = this.entries.get(name);
    if (!e) throw new Error(`${name} is missing`);
    if (e.packed > MAX_INFLATED) throw new Error(`${name} is too large`);
    // The local header repeats the name and may carry extra data: 1 KB covers it.
    const buf = await this.range(e.at, e.at + 30 + 1024 + e.packed);
    const from = 30 + buf.readUInt16LE(26) + buf.readUInt16LE(28);
    const data = buf.subarray(from, from + e.packed);
    return (e.method ? inflateRawSync(data, { maxOutputLength: MAX_INFLATED }) : data).toString('utf8');
  }
}

async function check(label, run) {
  try {
    console.log(`OK    ${label}: ${await run()}`);
  } catch (e) {
    console.log(`FAIL  ${label}: ${e.message}`);
    process.exitCode = 1;
  }
}

const kb = (n) => `${Math.ceil(n / 1024)} KB`;

async function main() {
  console.log(`OK    signed in as ${await login()}`);

  const shared = await listAll(`sharedWithMe = true and mimeType = '${FOLDER}' and trashed = false`);
  console.log(
    `OK    folders shared with it: ${shared.map((f) => `${f.name} (${f.id})`).join(', ') || 'none'}`,
  );
  const root = folderArg ? { id: folderArg, name: folderArg } : shared[0];
  if (!root) throw new Error('share the ebooks folder with that address (Viewer) and run this again');
  if (!folderArg && shared.length > 1) console.log(`      using the first one: ${root.name}`);

  const before = requests;
  const started = Date.now();
  const { files, folders, depth } = await walk(root);
  console.log(
    `OK    listed ${files.length} files in ${folders.size} folders, ${depth} levels below the main one: ` +
      `${requests - before} requests, ${((Date.now() - started) / 1000).toFixed(1)} s`,
  );
  await check('read-only access', async () => {
    const editable = files.filter((f) => f.capabilities?.canEdit).length;
    if (editable) throw new Error(`${editable} files could be edited: share the folder as Viewer`);
    return 'the account cannot edit any file';
  });

  const extensions = new Map();
  for (const f of files) {
    const ext = f.mimeType === SHORTCUT ? '(shortcut)' : extensionOf(f.name);
    extensions.set(ext, (extensions.get(ext) ?? 0) + 1);
  }
  const byCount = [...extensions].sort((a, b) => b[1] - a[1]);
  console.log(`\nExtensions: ${byCount.map(([ext, n]) => `${ext} ${n}`).join(', ')}`);

  const audioPerFolder = new Map();
  for (const f of files)
    if (kindOf(f) === 'audio') audioPerFolder.set(f.parent, (audioPerFolder.get(f.parent) ?? 0) + 1);
  const several = [...audioPerFolder.values()].filter((n) => n > 1).length;
  console.log(`Calibre folders: ${files.filter((f) => f.name === 'metadata.opf').length}`);
  console.log(`Folders with one audio file: ${audioPerFolder.size - several}, with several: ${several}`);
  const books = files.filter(kindOf);
  console.log(`Without MD5: ${books.filter((f) => !f.md5Checksum).length} of ${books.length} books`);
  console.log('Examples:');
  const step = Math.max(1, Math.floor(books.length / 15));
  for (let i = 0; i < books.length && i < step * 15; i += step) console.log(`  ${books[i].path}`);
  console.log('');

  const epubs = files.filter((f) => extensionOf(f.name) === 'epub' && Number(f.size) > 0);
  if (!epubs.length) console.log('--    EPUB: there is none to try');
  for (const f of epubs.slice(0, 3))
    await check(`EPUB without downloading it, ${f.name}`, async () => {
      const zip = new RemoteZip(f);
      await zip.open();
      const container = await zip.text('META-INF/container.xml');
      const opf = await zip.text(/full-path\s*=\s*["']([^"']+)/.exec(container)?.[1] ?? '');
      const field = (n) => new RegExp(`<dc:${n}\\b[^>]*>([^<]*)`).exec(opf)?.[1].trim() || '(empty)';
      return `"${field('title')}" by ${field('creator')}; read ${kb(zip.bytes)} of ${kb(zip.size)}`;
    });

  const pdfs = files.filter((f) => extensionOf(f.name) === 'pdf');
  if (!pdfs.length) console.log('--    PDF: there is none to try');
  else
    await check('PDF thumbnail', async () => {
      const withLink = pdfs.filter((f) => f.thumbnailLink);
      if (!withLink.length) throw new Error(`none of the ${pdfs.length} PDFs has one`);
      const url = new URL(withLink[0].thumbnailLink);
      // The token only goes to Google.
      if (url.protocol !== 'https:' || !/\.(googleusercontent|google)\.com$/.test(url.hostname))
        throw new Error(`unexpected host ${url.hostname}`);
      const res = await get(url);
      const size = (await res.arrayBuffer()).byteLength;
      return `${withLink.length} of ${pdfs.length} have one; the first is ${res.headers.get('content-type')}, ${kb(size)}`;
    });

  if (since)
    await check('changes since the last run', async () => {
      const page = await getJson('changes', {
        pageToken: since,
        pageSize: '100',
        fields: 'changes(removed,fileId,file(name,trashed))',
      });
      const names = page.changes.map((c) =>
        c.removed ? `${c.fileId} (removed)` : `${c.file?.name}${c.file?.trashed ? ' (trashed)' : ''}`,
      );
      return names.join(', ') || 'none';
    });
  else
    await check('change tracking', async () => {
      const { startPageToken } = await getJson('changes/startPageToken', {});
      return `add or move a file in the folder and run this again with --since ${startPageToken}`;
    });
}

main().catch((e) => {
  console.error(`FAIL  ${e.message}`);
  process.exitCode = 1;
});
