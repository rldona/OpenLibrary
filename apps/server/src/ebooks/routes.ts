import type { FastifyInstance } from 'fastify';
import {
  EbookDisconnectQuery,
  EbookFacetsQuery,
  EbookPatch,
  EbookQuery,
  EbookRemovalAnswer,
  EbookSourceInput,
  Id,
} from '@openlibrary/contracts';
import { requireAuth } from '../auth/routes.js';
import { parse } from '../errors.js';
import { tr } from '../i18n.js';
import type { EbooksService } from './service.js';

export async function ebookRoutes(app: FastifyInstance, opts: { ebooks: EbooksService }) {
  const { ebooks } = opts;
  app.addHook('preHandler', async (req) => void requireAuth(req));

  app.get('/ebooks', async (req) => ebooks.list(parse(EbookQuery, req.query, req.lang)));
  app.get('/ebooks/facets', async (req) =>
    ebooks.facets(parse(EbookFacetsQuery, req.query, req.lang).hidden),
  );
  app.get<{ Params: { id: string } }>('/ebooks/:id', async (req) =>
    ebooks.get(parse(Id, req.params.id, req.lang)),
  );

  /** Corrections and marks of the owner, or fields back to what the files say. */
  app.patch<{ Params: { id: string } }>('/ebooks/:id', async (req) =>
    ebooks.update(
      parse(Id, req.params.id, req.lang),
      parse(EbookPatch, req.body, req.lang),
      req.session?.id ?? null,
    ),
  );

  app.get('/ebooks/source', async (req) => ebooks.source(tr(req.lang)));
  app.get('/ebooks/source/folders', async () => ebooks.folders());
  app.put('/ebooks/source', async (req) => {
    await ebooks.connect(parse(EbookSourceInput, req.body, req.lang).folder);
    return ebooks.source(tr(req.lang));
  });
  app.delete('/ebooks/source', async (req) => {
    ebooks.disconnect(parse(EbookDisconnectQuery, req.query, req.lang).list);
    return ebooks.source(tr(req.lang));
  });
  /** Looks for changes in the background; the web polls GET /ebooks/source while `scanning`. */
  app.post('/ebooks/source/scan', async (req, reply) => {
    ebooks.start();
    reply.code(202);
    return ebooks.source(tr(req.lang));
  });
  app.post('/ebooks/source/confirm', async (req) => {
    ebooks.answerRemoval(parse(EbookRemovalAnswer, req.body, req.lang).action);
    return ebooks.source(tr(req.lang));
  });
}
