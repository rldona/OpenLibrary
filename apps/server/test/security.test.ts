/** What a stranger, or a hostile file, must not be able to do. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { zipSync } from 'fflate';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { MAX_LIBRARY_BYTES } from '../src/portability/import.js';
import { cellText, parseCsv, toCsv } from '../src/portability/csv.js';
import { makeApp, ORIGIN, PASSWORD, webClient } from './helpers.js';
import { VirtualAuthenticator } from './webauthn.js';

describe('without a session', () => {
  it('an upload is turned away before it is read', async () => {
    const { app } = await makeApp();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    try {
      for (const [path, type] of [
        ['/import', 'application/zip'],
        ['/assets', 'image/png'],
        ['/sync/push', 'application/json'],
        ['/books', 'application/json'],
        ['/ebooks/source/confirm', 'application/json'],
      ]) {
        // Only the headers and one byte are sent: whoever waits for the rest never answers.
        const status = await new Promise<number>((resolve, reject) => {
          const req = http.request(
            {
              port,
              path: `/api/v1${path}`,
              method: 'POST',
              headers: { 'content-type': type, 'content-length': 1000, origin: ORIGIN },
              timeout: 3000,
            },
            (res) => {
              resolve(res.statusCode!);
              req.destroy();
            },
          );
          req.on('timeout', () => req.destroy(new Error(`${path} waited for the body`)));
          req.on('error', reject);
          req.write('{');
        });
        expect(status, path).toBe(401);
      }
    } finally {
      await app.close();
    }
  });

  it('thousands of sign-ins started by others do not stop the owner from signing in with the passkey', async () => {
    const { app } = await makeApp({ env: { TRUST_PROXY: 'x-real-ip' } });
    const owner = await webClient(app);
    const key = new VirtualAuthenticator(ORIGIN, new URL(ORIGIN).hostname);
    const o = await owner.post('/auth/passkeys/options', { password: PASSWORD });
    const registered = { ceremonyId: o.body.ceremonyId, response: key.register(o.body.options), name: 'Key' };
    expect((await owner.post('/auth/passkeys/verify', registered)).status).toBe(201);

    const post = (url: string, payload: object, ip: string) =>
      app.inject({
        method: 'POST',
        url: `/api/v1/auth/login/passkey/${url}`,
        headers: { origin: ORIGIN, 'x-real-ip': ip },
        payload,
      });
    const mine = (await post('options', {}, '203.0.113.5')).json();
    for (let i = 0; i < 600; i++) {
      expect((await post('options', {}, `10.0.${i >> 8}.${i & 255}`)).statusCode).toBe(200);
    }
    const answer = { ceremonyId: mine.ceremonyId, response: key.login(mine.options) };
    expect((await post('verify', answer, '203.0.113.5')).statusCode).toBe(200);
  });

  it('a made-up ceremony is refused', async () => {
    const { app } = await makeApp();
    const far = Date.parse('2030-01-01').toString(36);
    for (const ceremonyId of ['x', `${far}.${'a'.repeat(22)}`, '__proto__']) {
      const r = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login/passkey/verify',
        headers: { origin: ORIGIN },
        payload: { ceremonyId, response: { id: 'x' } },
      });
      expect(r.statusCode).toBe(401);
    }
  });

  it('an IPv6 network has one budget, not one for each of its addresses', async () => {
    const { app } = await makeApp({ env: { TRUST_PROXY: 'x-real-ip' } });
    const ask = async (ip: string) =>
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login/passkey/options',
          headers: { origin: ORIGIN, 'x-real-ip': ip },
        })
      ).statusCode;
    for (let i = 0; i < 20; i++) expect(await ask(`2001:db8::${i.toString(16)}`)).toBe(200);
    expect(await ask('2001:db8::ffff')).toBe(429);
    expect(await ask('2001:db8:0:1::1')).toBe(200);
  });
});

describe('hostile files', () => {
  const upload = async (url: string, type: string, payload: Buffer) => {
    const { app } = await makeApp();
    const { token } = await webClient(app);
    return app.inject({
      method: 'POST',
      url: `/api/v1${url}`,
      headers: { origin: ORIGIN, 'content-type': type },
      cookies: { ol_session: token },
      payload,
    });
  };

  it('an SVG is not a cover, whatever it says it is', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="9" height="9"/></svg>';
    for (const text of [svg, `\uFEFF\n<?xml version="1.0"?>${svg}`]) {
      expect((await upload('/assets', 'image/jpeg', Buffer.from(text))).statusCode).toBe(400);
    }
  });

  it('the usual picture formats still are', async () => {
    const picture = sharp({ create: { width: 60, height: 90, channels: 3, background: '#a33' } });
    for (const format of ['jpeg', 'png', 'webp', 'gif', 'tiff', 'avif'] as const) {
      const r = await upload('/assets', `image/${format}`, await picture.clone().toFormat(format).toBuffer());
      expect(r.statusCode, format).toBe(201);
    }
  });

  it('a small zip that opens into too much is refused without opening it', async () => {
    const zip = Buffer.from(zipSync({ 'library.json': new Uint8Array(1024) }));
    // The size it declares, in the central directory.
    zip.writeUInt32LE(MAX_LIBRARY_BYTES + 1, zip.lastIndexOf(Buffer.from([0x50, 0x4b, 1, 2])) + 24);
    const r = await upload('/import?dryRun=true', 'application/zip', zip);
    expect(r.statusCode).toBe(400);
    expect(r.json().detail).toBe('The contents of this zip are too large.');
  });
});

describe('CSV', () => {
  it('no cell runs as a formula, and reading it back gives what was there', () => {
    const cells = ['=1+1', '+1', '-1', '@x', "'=1", "''-x", "'Tis", '¡Adiós!', '=A;"B"'];
    const back = parseCsv(
      toCsv(
        ['title'],
        cells.map((c) => [c]),
      ),
    ).slice(1);
    for (const { cells: c } of back) expect(c[0]).not.toMatch(/^[=+\-@]/);
    expect(back.map((r) => cellText(r.cells[0]!))).toEqual(cells);
    // Numbers are numbers.
    expect(toCsv(['n'], [[-1]])).toContain('\r\n-1\r\n');
  });
});
