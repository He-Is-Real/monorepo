import type { INestApplication } from '@nestjs/common';
import { TestDatabase } from '@heisreal/database/integration-testing';
import type { Surreal } from 'surrealdb';
import { startPublicRead } from './app';

/** Only api-admin says why a request failed, and only to staff (MDF2). */
describe('an unexpected error on a public service', () => {
  let t: TestDatabase;
  let app: INestApplication;

  afterAll(async () => {
    await app?.close();
    await t?.close();
  });

  it('answers a type, a title and a status, never the cause (REQ-ERR-002)', async () => {
    t = await TestDatabase.create();
    const db = await t.service('api_public_read');
    const started = await startPublicRead(t, undefined, db);
    app = started.app;
    Object.defineProperty(db, 'query', {
      value: () => {
        throw new Error('why it failed');
      },
      configurable: true,
    });
    try {
      const res = await fetch(`${started.url}/v1/stories`);
      expect([res.status, await res.json()]).toEqual([
        500,
        { type: 'about:blank', title: 'Internal server error', status: 500 },
      ]);
    } finally {
      delete (db as Partial<Surreal>).query;
    }
  });
});
