import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeApp } from './helpers.js';

describe('files of the web app', () => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'ol-web-'));
  let app: Awaited<ReturnType<typeof makeApp>>['app'];
  beforeAll(async () => {
    fs.mkdirSync(path.join(dist, 'assets'));
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>OpenLibrary</title>');
    fs.writeFileSync(path.join(dist, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    fs.writeFileSync(path.join(dist, 'assets', 'index-abc123.js'), 'export {};');
    ({ app } = await makeApp({ env: { WEB_DIST: dist } }));
  });
  afterAll(() => fs.rmSync(dist, { recursive: true, force: true }));
  const get = (url: string) => app.inject({ method: 'GET', url });

  it('keeps what has a hash in its name for good, and asks for the page every time', async () => {
    const js = await get('/assets/index-abc123.js');
    expect(js.statusCode).toBe(200);
    expect(js.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(js.headers.vary ?? '').not.toMatch(/accept-language/i);
    for (const url of ['/', '/index.html', '/locations?room=1']) {
      const page = await get(url);
      expect(page.body, url).toContain('OpenLibrary');
      expect(page.headers['cache-control'], url).toBe('no-cache');
    }
    expect((await get('/favicon.svg')).headers['cache-control']).toBe('public, max-age=86400');
  });

  it('answers 404 for the files of a previous build, not the page', async () => {
    const r = await get('/assets/index-old999.js');
    expect(r.statusCode).toBe(404);
    expect(r.headers['cache-control'] ?? '').not.toMatch(/immutable/);
  });
});
