import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { AssetId, CoverSearchParams, FetchAssetRequest, MetadataSearchParams } from '@openlibrary/contracts';
import { HttpError, notFound, parse } from '../errors.js';
import { requireAuth } from '../auth/routes.js';
import type { LookupService } from '../lookup/service.js';
import { MAX_UPLOAD_BYTES, type AssetService } from './service.js';

export async function assetAndLookupRoutes(
  app: FastifyInstance,
  opts: { assets: AssetService; lookup: LookupService },
) {
  const { assets, lookup } = opts;
  app.addHook('preHandler', async (req) => {
    requireAuth(req);
  });

  // Binary image in the body (image/jpeg, image/png, image/webp…).
  app.addContentTypeParser(
    /^image\//,
    { parseAs: 'buffer', bodyLimit: MAX_UPLOAD_BYTES },
    (_req, body, done) => done(null, body),
  );

  app.post('/assets', { bodyLimit: MAX_UPLOAD_BYTES }, async (req, reply) => {
    const body = req.body;
    if (!Buffer.isBuffer(body)) throw new HttpError(415, 'unsupported-media', 'errors.unsupportedMedia');
    reply.code(201);
    return assets.store(body, 'upload');
  });

  /** Stores the cover proposed by an external provider. */
  app.post('/assets/fetch', async (req, reply) => {
    const { url } = parse(FetchAssetRequest, req.body, req.lang);
    reply.code(201);
    return assets.fetchFromProvider(url);
  });

  // Apart from the general limit: scrolling through a large library asks for hundreds of covers a minute.
  const covers = { config: { rateLimit: { max: 6000, timeWindow: '1 minute' } } };
  type CoverRequest = { Params: { id: string }; Querystring: { size?: string } };
  app.get<CoverRequest>('/assets/:id', covers, async (req, reply) => {
    const id = parse(AssetId, req.params.id, req.lang);
    const size = req.query.size === 'full' ? 'full' : 'thumb';
    const file = assets.pathOf(id, size);
    const bytes = assets.get(id) && fs.statSync(file, { throwIfNoEntry: false })?.size;
    if (!bytes) throw notFound('errors.imageNotFound');
    // The same picture in every language.
    reply.removeHeader('vary').removeHeader('content-language');
    return reply
      .type('image/jpeg')
      .header('content-length', bytes)
      .header('cache-control', 'private, max-age=31536000, immutable')
      .send(fs.createReadStream(file));
  });

  app.get<{ Params: { isbn: string }; Querystring: { refresh?: string } }>(
    '/lookup/isbn/:isbn',
    async (req) => lookup.byIsbn(req.params.isbn, { refresh: req.query.refresh === '1', lang: req.lang }),
  );

  /**
   * Identifies a cover by the title/author text read on the phone. The query is logged at warn level
   * because it contains what the reader is looking at.
   */
  app.get<{ Querystring: { title?: string; author?: string } }>(
    '/lookup/search',
    { logLevel: 'warn' },
    async (req) => lookup.search(parse(MetadataSearchParams, req.query, req.lang)),
  );

  /** Other covers for a book, to compare with the one it has. Logged at warn level, as above. */
  app.get('/lookup/covers', { logLevel: 'warn' }, async (req) =>
    lookup.searchCovers(parse(CoverSearchParams, req.query, req.lang), req.lang),
  );
}
