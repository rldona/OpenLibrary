import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import compress from '@fastify/compress';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { API_PREFIX, pickLang, type HealthResponse, type Lang, type Problem } from '@openlibrary/contracts';
import type { Config, TrustProxy } from './config.js';
import { getMeta, type Db } from './db/client.js';
import { forbidden, HttpError } from './errors.js';
import { tr } from './i18n.js';
import { PasskeyService } from './auth/passkeys.js';
import { authRoutes, installSessionHook, requireAuth, SESSION_COOKIE } from './auth/routes.js';
import { throttleKey } from './auth/throttleKey.js';
import { AuthService, type Clock } from './auth/service.js';
import { CatalogService } from './catalog/service.js';
import { catalogRoutes } from './catalog/routes.js';
import { AssetService } from './assets/service.js';
import { assetAndLookupRoutes } from './assets/routes.js';
import { LookupService } from './lookup/service.js';
import { SyncService } from './sync/service.js';
import { syncRoutes } from './sync/routes.js';
import { StatsService } from './stats/service.js';
import { ExportService } from './portability/export.js';
import { ImportService } from './portability/import.js';
import { portabilityRoutes } from './portability/routes.js';
import { withGoogleBooksKey, type Fetch } from './lookup/providers.js';
import { DriveBackupService } from './drive/service.js';
import { driveBackupRoutes } from './drive/routes.js';
import { EbooksService } from './ebooks/service.js';
import { ebookRoutes } from './ebooks/routes.js';

declare module 'fastify' {
  interface FastifyInstance {
    /** Backups to Google Drive; server.ts starts its scheduler. */
    drive: DriveBackupService;
    /** Ebooks read from a Drive folder; server.ts starts its scheduler. */
    ebooks: EbooksService;
  }
  interface FastifyRequest {
    /** Language negotiated from Accept-Language (default English). */
    lang: Lang;
    /** Client address according to TRUST_PROXY: the key for the login lockout and rate limits. */
    clientIp: string;
  }
}

/** TRUST_PROXY as Fastify expects it. A hop count trusts that many proxies, closest first. */
function fastifyTrustProxy(t: TrustProxy): boolean | ((address: string, hop: number) => boolean) {
  if (typeof t === 'number') return (_address, hop) => hop < t;
  return typeof t === 'boolean' ? t : false;
}

/** First address of a proxy header (one value, or a comma-separated list). */
function headerIp(v: string | string[] | undefined): string | undefined {
  const first = (Array.isArray(v) ? v[0] : v)?.split(',')[0]?.trim();
  return first && first.length <= 64 ? first : undefined;
}

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * CSRF protection for cookie-authenticated requests:
 * - If the browser sends Origin, it must be one of the allowed origins.
 * - Without Origin but with Sec-Fetch-Site, it must be same-origin.
 * - Clients without browser headers (Android, curl) only pass if they do not use the session cookie.
 * Requests with Authorization: Bearer do not rely on cookies and skip this check.
 */
function checkCsrf(req: FastifyRequest, config: Config): void {
  if (!UNSAFE.has(req.method)) return;
  if (req.headers.authorization?.startsWith('Bearer ')) return;
  const origin = req.headers.origin;
  if (origin) {
    if (!config.allowedOrigins.has(origin)) throw forbidden('errors.originNotAllowed', { origin });
    return;
  }
  const site = req.headers['sec-fetch-site'];
  if (site) {
    if (site !== 'same-origin' && site !== 'none') throw forbidden('errors.crossSite');
    return;
  }
  if (req.cookies[SESSION_COOKIE]) throw forbidden('errors.missingOrigin');
}

function problem(
  lang: Lang,
  status: number,
  code: string,
  detail: string,
  extra: Record<string, unknown> = {},
): Problem {
  const t = tr(lang);
  const title = t(`title.${status}`);
  return {
    type: `https://openlibrary.local/problems/${code}`,
    title: title.startsWith('title.') ? 'Error' : title,
    status,
    code,
    detail,
    ...extra,
  };
}

export async function buildApp(deps: {
  config: Config;
  db: Db;
  now?: Clock;
  /** Injectable in tests so they never depend on the Internet. */
  fetch?: Fetch;
}): Promise<FastifyInstance> {
  const { config, db } = deps;
  const auth = new AuthService(db, config.sessionTtlMs, deps.now);
  const passkeys = new PasskeyService(db, config.passkeys, deps.now);
  const catalog = new CatalogService(db, deps.now);
  const assets = new AssetService(db, config.assetsDir, deps.fetch);
  const lookup = new LookupService(
    db,
    catalog,
    withGoogleBooksKey(deps.fetch ?? fetch, config.googleBooksKey),
    deps.now,
  );

  const app = Fastify({
    trustProxy: fastifyTrustProxy(config.trustProxy),
    bodyLimit: 1024 * 1024,
    logger:
      config.env === 'test'
        ? false
        : {
            level: config.logLevel,
            redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
          },
  });

  const drive = new DriveBackupService(
    db,
    config,
    (id, size) => assets.pathOf(id, size),
    deps.fetch,
    deps.now,
    { info: (o, m) => app.log.info(o, m), warn: (o, m) => app.log.warn(o, m) },
  );
  app.decorate('drive', drive);
  app.addHook('onClose', async () => drive.stopScheduler());

  const ebooks = new EbooksService(db, assets, config.ebooksAccount, deps.fetch, deps.now, {
    info: (o, m) => app.log.info(o, m),
    warn: (o, m) => app.log.warn(o, m),
  });
  app.decorate('ebooks', ebooks);
  const sync = new SyncService(db, catalog, ebooks, deps.now);
  app.addHook('onClose', async () => ebooks.stop());

  app.decorateRequest('lang', 'en');
  app.decorateRequest('clientIp', '');
  const ipHeader = typeof config.trustProxy === 'object' ? config.trustProxy.header : undefined;
  app.addHook('onRequest', async (req, reply) => {
    req.clientIp = (ipHeader && headerIp(req.headers[ipHeader])) || req.ip;
    req.lang = pickLang(req.headers['accept-language']);
    reply.header('content-language', req.lang);
    reply.header('vary', 'Accept-Language');
  });

  await app.register(cookie);
  // The sync snapshot of a large library is several MB of JSON: gzip/brotli cut it about tenfold.
  await app.register(compress, { threshold: 1024 });
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        // Preview of covers proposed by providers (they are copied to the server on save).
        imgSrc: [
          "'self'",
          'data:',
          'blob:',
          'https://covers.openlibrary.org',
          'https://archive.org',
          'https://*.archive.org',
          'https://books.google.com',
          'https://*.googleusercontent.com',
          'https://*.mzstatic.com', // Apple Books
        ],
        styleSrc: ["'self'", "'unsafe-inline'"],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: config.secureCookies ? [] : null,
      },
    },
    hsts: config.secureCookies ? { maxAge: 31536000 } : false,
    crossOriginEmbedderPolicy: false,
  });
  await app.register(rateLimit, {
    global: true,
    max: 600,
    timeWindow: '1 minute',
    keyGenerator: (req) => throttleKey(req.clientIp),
  });

  installSessionHook(app, auth);
  // Before the body is read, like the session (requireSession).
  app.addHook('preParsing', async (req) => checkCsrf(req, config));

  app.setErrorHandler((err, req, reply) => {
    const t = tr(req.lang);
    let status = 500;
    let code = 'internal';
    let detail = t('errors.unexpected');
    let extra: Record<string, unknown> = {};
    if (err instanceof HttpError) {
      ({ status, code } = err);
      detail = t(err.key, err.params);
      extra = err.extra;
    } else if (typeof (err as { statusCode?: number }).statusCode === 'number') {
      status = (err as { statusCode: number }).statusCode;
      code = status === 429 ? 'rate-limited' : 'http';
      detail = status === 429 ? t('errors.rateLimited') : (err as Error).message;
    }
    if (status >= 500) req.log.error(err);
    if (typeof extra.retryAfterSeconds === 'number')
      reply.header('retry-after', String(extra.retryAfterSeconds));
    return reply
      .code(status)
      .type('application/problem+json')
      .send(problem(req.lang, status, code, detail, extra));
  });

  await app.register(
    async (api) => {
      api.get('/health', async () => {
        const body: HealthResponse = {
          status: 'ok',
          version: config.version,
          epoch: getMeta(db, 'epoch') ?? '',
          time: new Date().toISOString(),
        };
        return body;
      });
      await api.register(authRoutes, { auth, passkeys, config });
      await api.register(catalogRoutes, { catalog });
      await api.register(assetAndLookupRoutes, { assets, lookup });
      await api.register(syncRoutes, { sync });
      await api.register(driveBackupRoutes, { drive });
      await api.register(ebookRoutes, { ebooks });
      await api.register(portabilityRoutes, {
        exporter: new ExportService(db, assets, config.version, deps.now),
        importer: new ImportService(db, catalog, assets, ebooks, deps.now),
        dataDir: config.dataDir,
        weeklyBackup: config.backupSchedule === 'weekly',
        now: deps.now ?? (() => new Date()),
      });
      const stats = new StatsService(db);
      api.get('/stats', async (req) => {
        requireAuth(req);
        return stats.stats();
      });
    },
    { prefix: API_PREFIX },
  );

  // Digital Asset Links: lets the Android app use the passkeys of this site (Credential Manager).
  if (config.android.certFingerprints.length > 0) {
    const links = [
      {
        relation: [
          'delegate_permission/common.handle_all_urls',
          'delegate_permission/common.get_login_creds',
        ],
        target: {
          namespace: 'android_app',
          package_name: config.android.packageName,
          sha256_cert_fingerprints: config.android.certFingerprints,
        },
      },
    ];
    app.get('/.well-known/assetlinks.json', async (_req, reply) =>
      reply.header('cache-control', 'public, max-age=3600').send(links),
    );
  }

  // Built web app (SPA): static files plus index.html fallback for client-side routes.
  const webDist = config.webDist;
  const hasWeb = !!webDist && fs.existsSync(path.join(webDist, 'index.html'));
  if (hasWeb)
    await app.register(fastifyStatic, {
      root: webDist,
      wildcard: false,
      cacheControl: false,
      setHeaders: (reply, file) => {
        // The build puts a hash of the content in the names under assets/: those never change. The page that
        // names them is asked for every time, so a deploy is seen on the next visit.
        const { dir, base } = path.parse(path.relative(webDist, file));
        reply.header(
          'cache-control',
          dir.split(path.sep)[0] === 'assets'
            ? 'public, max-age=31536000, immutable'
            : base === 'index.html'
              ? 'no-cache'
              : 'public, max-age=86400',
        );
        reply.removeHeader('content-language');
        reply.removeHeader('vary');
      },
    });
  app.setNotFoundHandler((req, reply) => {
    // A file of a previous build is gone, not a page of the app: the web reloads itself when it gets a 404.
    if (hasWeb && req.method === 'GET' && !/^\/(api|assets)\//.test(req.url)) {
      return reply.sendFile('index.html');
    }
    const detail = tr(req.lang)('errors.routeNotFound', {
      method: req.method,
      path: req.url.split('?')[0] ?? '',
    });
    return reply
      .code(404)
      .type('application/problem+json')
      .send(problem(req.lang, 404, 'not-found', detail));
  });

  return app;
}
