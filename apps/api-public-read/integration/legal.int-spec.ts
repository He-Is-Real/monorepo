import type { INestApplication } from '@nestjs/common';
import {
  publishVersion,
  TestDatabase,
} from '@heisreal/database/integration-testing';
import { startPublicRead } from './app';

/**
 * Plan 4e: the legal texts as /privacy, /terms and every agree page read them, the texts /get-ready
 * reads, and the sharing principles (no page shows them), on
 * api-public-read's read-only login. Every response is checked against the contract.
 */
describe('GET /v1/legal/documents on SurrealDB', () => {
  let t: TestDatabase;
  let app: INestApplication;
  let url: string;

  beforeAll(async () => {
    t = await TestDatabase.create();
    // Version 0 of each text comes with the migration (data/0002); an admin saves version 1.
    await publishVersion(t, 'privacyNotice', '## Privacy notice, version 1');
    ({ app, url } = await startPublicRead(t));
  });
  afterAll(async () => {
    await app?.close();
    await t?.close();
  });

  it('serves the latest version with its words, and every version newest first (REQ-CON-044, REQ-CON-045, REQ-CON-047)', async () => {
    const res = await fetch(`${url}/v1/legal/documents/privacy-notice`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      latest: { version: number; content: string; releaseDate: string };
      versions: { version: number; releaseDate: string }[];
    };
    expect(body).toMatchObject({
      document: 'privacy-notice',
      latest: { version: 1, content: '## Privacy notice, version 1' },
    });
    expect(body.versions.map((v) => v.version)).toEqual([1, 0]);
    expect(body.versions[0].releaseDate).toBe(body.latest.releaseDate);
    // Never who saved it.
    expect(JSON.stringify(body)).not.toMatch(/user:|actor|publishedBy/);

    const again = await fetch(`${url}/v1/legal/documents/privacy-notice`, {
      headers: { 'if-none-match': String(res.headers.get('etag')) },
    });
    expect(again.status).toBe(304);
  });

  it('serves an older version by its number, saying whether it is the latest (REQ-CON-045)', async () => {
    const old = await fetch(
      `${url}/v1/legal/documents/privacy-notice/versions/0`,
    );
    expect(old.status).toBe(200);
    expect(await old.json()).toMatchObject({
      document: 'privacy-notice',
      version: 0,
      latest: false,
    });
    const current = await fetch(
      `${url}/v1/legal/documents/privacy-notice/versions/1`,
    );
    expect(await current.json()).toMatchObject({
      version: 1,
      content: '## Privacy notice, version 1',
      latest: true,
    });
  });

  it.each([
    ['preparation-guidelines', '## Lighting'],
    ['guiding-questions', '1. What were your thoughts'],
  ])(
    'serves %s as /get-ready reads it (REQ-BRW-095)',
    async (document, words) => {
      const res = await fetch(`${url}/v1/legal/documents/${document}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        document,
        latest: { version: 0, content: expect.stringContaining(words) },
      });
    },
  );

  it('serves the sharing principles by version to everyone (REQ-CON-062)', async () => {
    const res = await fetch(
      `${url}/v1/legal/documents/sharing-principles/versions/0`,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      document: 'sharing-principles',
      version: 0,
      latest: true,
      content: expect.stringContaining('## 1. Biblical Integrity'),
    });
  });

  it.each([
    '/v1/legal/documents/privacy',
    '/v1/legal/documents/privacy-notice/versions/2',
    '/v1/legal/documents/privacy-notice/versions/-1',
    '/v1/legal/documents/privacy-notice/versions/v1',
  ])('answers 404 for %s', async (path) => {
    const res = await fetch(`${url}${path}`);
    expect(res.status).toBe(404);
  });
});
