import { randomUUID } from 'node:crypto';
import { type APIRequestContext, expect, test } from './policy-watch';
import { Contract } from '@heisreal/contracts/testing';
import { fixtureToken, STUB_URL, STUB_USER_URL } from './servers';

// T3: the stub api-public-read (stub-api.mjs) answers as libs/contracts/openapi/
// api-public-read.yaml says, like the real service does in its integration tests
// (apps/api-public-read/integration/contract.ts). Every kind of answer the stub gives is
// checked: lists with filters, search and cursors, every story, related, health and the
// errors. One device: none of this depends on the screen.

const STUB = STUB_URL;
const contract = new Contract('api-public-read.yaml');

// eslint-disable-next-line no-empty-pattern
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== 'desktop-1280', 'one device');
});

async function check(request: APIRequestContext, path: string) {
  const res = await request.get(`${STUB}${path}`, { maxRedirects: 0 });
  const text = await res.text();
  const problems = contract.problems({
    method: 'GET',
    path: new URL(res.url()).pathname,
    status: res.status(),
    contentType: res.headers()['content-type'] ?? null,
    body: text === '' ? undefined : JSON.parse(text),
  });
  expect(problems, path).toEqual([]);
  return {
    status: res.status(),
    body: text === '' ? undefined : JSON.parse(text),
  };
}

test('every list page, filter and search the stub serves fits the contract', async ({
  request,
}) => {
  for (const query of [
    '',
    '?limit=15',
    '?theme=healing&format=video',
    '?theme=healing&theme=hope',
    '?theme=no_such_theme',
    '?format=audio&sort=oldest',
    '?q=placeholder',
    '?q=nothing-matches-this',
    '?theme=hide_test',
  ]) {
    let path = `/v1/stories${query}`;
    for (let pages = 0; pages < 10; pages++) {
      const { status, body } = await check(request, path);
      expect(status, path).toBe(200);
      if (!body.nextCursor) break;
      const sep = query ? '&' : '?';
      path = `/v1/stories${query}${sep}cursor=${body.nextCursor}`;
    }
  }
  expect((await check(request, '/v1/stories?cursor=forged')).status).toBe(400);
  // Cards by id (hearts kept on a device, M2).
  const byId = await check(
    request,
    '/v1/stories?id=browse_01&id=browse_02&id=no_such',
  );
  expect(byId.status).toBe(200);
  expect(byId.body.data.map((s: { id: string }) => s.id)).toEqual([
    'browse_01',
    'browse_02',
  ]);
  expect(
    (await check(request, '/v1/stories?id=browse_01&limit=5')).status,
  ).toBe(400);
});

test('every story and its related list fit the contract', async ({
  request,
}) => {
  const slugs: string[] = [];
  let path = '/v1/stories?limit=50';
  for (;;) {
    const { body } = await check(request, path);
    slugs.push(...body.data.map((s: { slug: string }) => s.slug));
    if (!body.nextCursor) break;
    path = `/v1/stories?limit=50&cursor=${body.nextCursor}`;
  }
  expect(slugs.length).toBeGreaterThan(50);
  for (const slug of [
    ...slugs,
    'test-story-walking-skeleton',
    'long-story',
    'transcript-video',
  ]) {
    expect((await check(request, `/v1/stories/${slug}`)).status).toBe(200);
    expect((await check(request, `/v1/stories/${slug}/related`)).status).toBe(
      200,
    );
  }
  expect((await check(request, '/health')).status).toBe(200);
});

test('the founder’s video routes fit the contract', async ({ request }) => {
  for (const key of ['founder-intro', 'next-steps']) {
    const { status, body } = await check(request, `/v1/site-videos/${key}`);
    expect(status, key).toBe(200);
    expect(body.key).toBe(key);
  }
  expect((await check(request, '/v1/site-videos/contact')).status).toBe(404);
});

test('the four legal texts, the sharing principles, the Get ready texts and their versions fit the contract (plan 4e)', async ({
  request,
}) => {
  for (const document of [
    'terms-of-use',
    'testimony-consent',
    'social-media-sharing-consent',
    'privacy-notice',
    'sharing-principles',
    'preparation-guidelines',
    'guiding-questions',
  ]) {
    const { status, body } = await check(
      request,
      `/v1/legal/documents/${document}`,
    );
    expect(status, document).toBe(200);
    expect(body.versions.at(-1).version, document).toBe(0);
    for (const { version } of body.versions) {
      const one = await check(
        request,
        `/v1/legal/documents/${document}/versions/${version}`,
      );
      expect(one.status).toBe(200);
      expect(one.body.latest).toBe(version === body.latest.version);
    }
    expect(
      (await check(request, `/v1/legal/documents/${document}/versions/99`))
        .status,
    ).toBe(404);
  }
  expect((await check(request, '/v1/legal/documents/no-such')).status).toBe(
    404,
  );
});

test('the stub’s errors fit the contract', async ({ request }) => {
  expect((await check(request, '/v1/themes')).status).toBe(200);
  expect((await check(request, '/v1/stories/no-such-story')).status).toBe(404);
  expect(
    (await check(request, '/v1/stories/no-such-story/related')).status,
  ).toBe(404);
  expect((await check(request, '/v1/stories/restarting')).status).toBe(503);
});

// T3: the stub api-user (stub-api-user.mjs) answers as api-user.yaml says, like the real
// service in its integration tests (apps/api-user/integration).
const userContract = new Contract('api-user.yaml');

test('the stub api-user’s account bootstrap fits the contract', async ({
  request,
}) => {
  const get = async (path: string, headers: Record<string, string> = {}) => {
    const res = await request.get(`${STUB_USER_URL}${path}`, { headers });
    const text = await res.text();
    expect(
      userContract.problems({
        method: 'GET',
        path,
        status: res.status(),
        contentType: res.headers()['content-type'] ?? null,
        body: text === '' ? undefined : JSON.parse(text),
      }),
      path,
    ).toEqual([]);
    return res;
  };
  const signedIn = { authorization: `Bearer ${fixtureToken()}` };
  const account = await get('/v1/account', signedIn);
  expect(account.status()).toBe(200);
  const etag = account.headers()['etag'];
  expect(
    (await get('/v1/account', { ...signedIn, 'if-none-match': etag })).status(),
  ).toBe(304);
  expect((await get('/v1/account')).status()).toBe(401);
  expect((await get('/health')).status()).toBe(200);
  // Download my data (M2 plan PR 12): a session with stories, agreements and a video draft.
  const session = `export-${randomUUID()}`;
  await request.post(`${STUB_USER_URL}/__e2e/sessions/${session}`, {
    data: {
      testimony: 3,
      stories: [
        {
          id: 'e1',
          status: 'editing',
          submittedAt: '2026-10-20T12:00:00.000Z',
          title: 'Mine',
          themeIds: ['healing'],
          rejectionFeedback: 'A little more, please.',
        },
        {
          id: 'e2',
          title: 'My video',
          primaryFormat: 'video',
          videoId: '00000000-0000-4000-8000-000000000001',
        },
      ],
    },
  });
  const mine = { authorization: `Bearer ${fixtureToken(session)}` };
  expect((await get('/v1/account/export', mine)).status()).toBe(200);
  const failing = `export-fails-${randomUUID()}`;
  expect(
    (
      await get('/v1/account/export', {
        authorization: `Bearer ${fixtureToken(failing)}`,
      })
    ).status(),
  ).toBe(503);
  expect((await get('/v1/account/export')).status()).toBe(401);
});

test('the stub api-user’s hearts fit the contract', async ({ request }) => {
  const send = async (
    method: 'GET' | 'PUT' | 'DELETE',
    path: string,
    headers: Record<string, string> = {},
  ) => {
    const res = await request.fetch(`${STUB_USER_URL}${path}`, {
      method,
      headers,
    });
    const text = await res.text();
    expect(
      userContract.problems({
        method,
        path: new URL(res.url()).pathname,
        status: res.status(),
        contentType: res.headers()['content-type'] ?? null,
        body: text === '' ? undefined : JSON.parse(text),
      }),
      `${method} ${path}`,
    ).toEqual([]);
    return res;
  };
  // Its own session, so no other test's (or repeat's) hearts show up.
  const me = {
    authorization: `Bearer ${fixtureToken(`contract-${randomUUID()}`)}`,
  };
  // Plan 4e: a person on older terms can't add a heart until they agree to the latest.
  const older = `older-terms-contract-${randomUUID()}`;
  await request.post(`${STUB_USER_URL}/__e2e/sessions/${older}`, {
    data: { terms: 0 },
  });
  const noConsent = { authorization: `Bearer ${fixtureToken(older)}` };
  const list = '/v1/account/favourites';
  expect((await send('PUT', `${list}/browse_01`, me)).status()).toBe(204);
  expect((await send('PUT', `${list}/browse_02`, me)).status()).toBe(204);
  expect((await send('PUT', `${list}/no_such`, me)).status()).toBe(404);
  expect((await send('PUT', `${list}/browse_01`, noConsent)).status()).toBe(
    403,
  );
  const page = await send('GET', `${list}?limit=1`, me);
  expect(page.status()).toBe(200);
  const { data, nextCursor } = await page.json();
  expect(data.map((s: { id: string }) => s.id)).toEqual(['browse_02']);
  expect(
    (await send('GET', `${list}?limit=1&cursor=${nextCursor}`, me)).status(),
  ).toBe(200);
  const among = await send(
    'GET',
    `${list}?storyId=browse_01&storyId=browse_03`,
    me,
  );
  expect((await among.json()).data.map((s: { id: string }) => s.id)).toEqual([
    'browse_01',
  ]);
  expect(
    (
      await send('GET', list, {
        ...me,
        'if-none-match': (await send('GET', list, me)).headers()['etag'],
      })
    ).status(),
  ).toBe(304);
  expect((await send('GET', `${list}?storyId=a&limit=2`, me)).status()).toBe(
    400,
  );
  expect((await send('DELETE', `${list}/browse_01`, me)).status()).toBe(204);
  expect((await send('GET', list)).status()).toBe(401);
  expect((await send('PUT', `${list}/browse_01`)).status()).toBe(401);
  expect((await send('DELETE', `${list}/browse_01`)).status()).toBe(401);
});

/**
 * Calls the stub api-user as a new person of its own (a UUID session, so no other test or repeat
 * shares it) and checks every answer against api-user.yaml.
 */
async function userCaller(request: APIRequestContext, seed: object) {
  const session = `contract-${randomUUID()}`;
  await request.post(`${STUB_USER_URL}/__e2e/sessions/${session}`, {
    data: seed,
  });
  const auth = { authorization: `Bearer ${fixtureToken(session)}` };
  return async (
    method: string,
    path: string,
    {
      data,
      headers = {},
    }: { data?: unknown; headers?: Record<string, string> } = {},
  ) => {
    const res = await request.fetch(`${STUB_USER_URL}${path}`, {
      method,
      headers: { ...auth, ...headers },
      data,
    });
    const text = await res.text();
    const body = text === '' ? undefined : JSON.parse(text);
    expect(
      userContract.problems({
        method,
        path: path.split('?')[0],
        status: res.status(),
        contentType: res.headers()['content-type'] ?? null,
        body,
      }),
      `${method} ${path} ${res.status()}`,
    ).toEqual([]);
    return { status: res.status(), body };
  };
}
const key = () => `contract-${randomUUID()}`;

// One check per answer the share flow and the profile read. The rules behind them (limits,
// versions, locking) are the real api-user's, checked in its integration tests.
test('the stub api-user’s submit flow answers fit the contract', async ({
  request,
}) => {
  const call = await userCaller(request, { terms: 0 });
  const draft = {
    title: 'T',
    primaryFormat: 'written',
    body: 'A story long enough to submit. '.repeat(8),
    themeIds: ['hope'],
  };
  const create = (data: object = draft) =>
    call('POST', '/v1/stories', {
      data,
      headers: { 'idempotency-key': key() },
    });
  const agree = (agreement: string, version: number) =>
    call('POST', `/v1/account/agreements/${agreement}`, {
      data: { version },
    });

  expect((await call('GET', '/v1/account/limits')).status).toBe(200);
  expect((await call('GET', '/v1/themes')).status).toBe(200);
  // A refusal with a code (the agree-again screen reads it), then the agreements.
  expect((await create()).status).toBe(403);
  expect((await agree('terms-of-use', 2)).status).toBe(200);
  expect((await agree('testimony-consent', 3)).status).toBe(200);
  expect((await create()).status).toBe(403);
  expect((await agree('sharing-principles', 1)).status).toBe(200);
  // A refusal with field errors (the form reads their pointers).
  expect((await create({ title: ' ' })).status).toBe(400);
  const created = await create();
  expect(created.status).toBe(201);
  const id = created.body.id;
  expect((await call('GET', '/v1/account/stories?status=editing')).status).toBe(
    200,
  );
  expect((await call('GET', `/v1/account/stories/${id}`)).status).toBe(200);
  const patched = await call('PATCH', `/v1/stories/${id}`, {
    data: { bylineName: 'Sam' },
    headers: {
      'content-type': 'application/merge-patch+json',
      'if-match': '"1"',
    },
  });
  expect(patched.status).toBe(200);
  const submitted = await call('POST', `/v1/stories/${id}/submit`, {
    data: { socialMediaSharingConsent: { version: 1 } },
    headers: {
      'if-match': `"${patched.body.version}"`,
      'idempotency-key': key(),
    },
  });
  expect(submitted.status).toBe(200);
  const editing = await call('POST', `/v1/stories/${id}/edit`, {
    headers: { 'if-match': `"${submitted.body.version}"` },
  });
  expect(editing.status).toBe(200);
  // Being edited already: only a story waiting, published or hidden can be taken down to edit.
  expect(
    (
      await call('POST', `/v1/stories/${id}/edit`, {
        headers: { 'if-match': `"${editing.body.version}"` },
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await call('DELETE', `/v1/stories/${id}`, {
        headers: { 'if-match': `"${editing.body.version}"` },
      })
    ).status,
  ).toBe(204);
  expect((await call('DELETE', '/v1/account')).status).toBe(202);
});

test('the stub api-user’s upload answers fit the contract (M2 plan PR 7)', async ({
  request,
}) => {
  const call = await userCaller(request, { testimony: 3 });
  const created = await call('POST', '/v1/stories', {
    data: { title: 'My video', primaryFormat: 'video', themeIds: ['hope'] },
    headers: { 'idempotency-key': key() },
  });
  expect(created.status).toBe(201);
  const id = created.body.id;
  const file = {
    format: 'video',
    contentType: 'video/mp4',
    fileSizeBytes: 1000,
    durationSeconds: 3,
  };
  const upload = (data: object) =>
    call('POST', `/v1/stories/${id}/upload-url`, {
      data,
      headers: { 'idempotency-key': key(), 'if-match': '"1"' },
    });
  expect((await upload({ ...file, resume: true })).status).toBe(409);
  const target = await upload(file);
  expect(target.status).toBe(200);
  // Submitting before the file has arrived: a refusal the upload step reads.
  const early = await call('POST', `/v1/stories/${id}/submit`, {
    headers: {
      'if-match': `"${target.body.version}"`,
      'idempotency-key': key(),
    },
  });
  expect(early.status).toBe(409);
  expect((await call('GET', `/v1/account/stories/${id}`)).status).toBe(200);
  expect((await call('GET', '/v1/account/limits')).status).toBe(200);
});

// Plan 4e: the stub api-admin's legal texts (/admin/consent) answer as api-admin.yaml says.
const adminContract = new Contract('api-admin.yaml');

test('the stub api-admin’s legal texts fit the contract', async ({
  request,
}) => {
  const admin = {
    authorization: `Bearer ${fixtureToken(`admin-contract${Date.now()}`)}`,
  };
  const call = async (
    method: 'GET' | 'POST',
    path: string,
    { data, headers = admin }: { data?: unknown; headers?: object } = {},
  ) => {
    const res = await request.fetch(`${STUB_USER_URL}${path}`, {
      method,
      headers: headers as Record<string, string>,
      data,
    });
    const text = await res.text();
    const body = text === '' ? undefined : JSON.parse(text);
    expect(
      adminContract.problems({
        method,
        path,
        status: res.status(),
        contentType: res.headers()['content-type'] ?? null,
        body,
      }),
      `${method} ${path} ${res.status()}`,
    ).toEqual([]);
    return { status: res.status(), body };
  };
  const path = '/v1/admin/legal-documents/privacy-notice/versions';
  const list = await call('GET', path);
  expect(list.status).toBe(200);
  const next = list.body.latest.version + 1;
  const content = `${list.body.latest.content}\n\nOne more line.`;
  expect((await call('POST', path, { data: { version: next } })).status).toBe(
    400,
  );
  expect(
    (await call('POST', path, { data: { version: next, content } })).status,
  ).toBe(201);
  // The same number again, as a second admin would send it: nothing is written.
  expect(
    (await call('POST', path, { data: { version: next, content } })).body.code,
  ).toBe('document_changed');
  expect((await call('GET', path)).body.latest.version).toBe(next);
  expect(
    (await call('GET', '/v1/admin/legal-documents/no-such/versions')).status,
  ).toBe(404);
  expect(
    (
      await call('GET', path, {
        headers: { authorization: `Bearer ${fixtureToken('contract')}` },
      })
    ).status,
  ).toBe(403);
  expect((await call('GET', path, { headers: {} })).status).toBe(401);
});

// M3 plan PR 4: the stub api-admin's staff list (/admin/staff) answers as api-admin.yaml says.
test('the stub api-admin’s staff list fits the contract', async ({
  request,
}) => {
  const admin = {
    authorization: `Bearer ${fixtureToken(`admin-contract${Date.now()}`)}`,
  };
  const call = async (
    method: 'GET' | 'PUT' | 'DELETE',
    path: string,
    { data, headers = admin }: { data?: unknown; headers?: object } = {},
  ) => {
    const res = await request.fetch(`${STUB_USER_URL}${path}`, {
      method,
      headers: headers as Record<string, string>,
      data,
    });
    const text = await res.text();
    const body = text === '' ? undefined : JSON.parse(text);
    expect(
      adminContract.problems({
        method,
        path,
        status: res.status(),
        contentType: res.headers()['content-type'] ?? null,
        body,
      }),
      `${method} ${path} ${res.status()}`,
    ).toEqual([]);
    return { status: res.status(), body };
  };
  expect((await call('GET', '/v1/admin/staff')).status).toBe(200);
  const ann = '/v1/admin/staff/ann%40heisreal.today';
  expect((await call('PUT', ann, { data: { role: 'Moderator' } })).status).toBe(
    200,
  );
  expect((await call('PUT', ann, { data: { role: 'User' } })).status).toBe(400);
  expect(
    (
      await call('PUT', '/v1/admin/staff/ann%40example.com', {
        data: { role: 'Admin' },
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await call('PUT', '/v1/admin/staff/nobody%40heisreal.today', {
        data: { role: 'Moderator' },
      })
    ).status,
  ).toBe(400);
  expect((await call('DELETE', ann)).status).toBe(204);
  expect(
    (await call('DELETE', '/v1/admin/staff/info%40heisreal.today')).status,
  ).toBe(204);
  expect(
    (await call('DELETE', '/v1/admin/staff/joel%40heisreal.today')).body.code,
  ).toBe('last_admin');
  const moderator = {
    authorization: `Bearer ${fixtureToken(`moderator-contract${Date.now()}`)}`,
  };
  expect(
    (await call('GET', '/v1/admin/staff', { headers: moderator })).status,
  ).toBe(200);
  expect(
    (await call('PUT', ann, { data: { role: 'Admin' }, headers: moderator }))
      .status,
  ).toBe(403);
  expect(
    (
      await call('GET', '/v1/admin/staff', {
        headers: { authorization: `Bearer ${fixtureToken('contract')}` },
      })
    ).status,
  ).toBe(403);
});

// Block list: the stub api-admin's block list (/admin/block-list) answers as
// api-admin.yaml says.
test('the stub api-admin’s block list fits the contract', async ({
  request,
}) => {
  const admin = {
    authorization: `Bearer ${fixtureToken(`admin-contract${Date.now()}`)}`,
  };
  const call = async (
    method: 'GET' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    headers: object = admin,
    data?: object,
  ) => {
    const res = await request.fetch(`${STUB_USER_URL}${path}`, {
      method,
      headers: headers as Record<string, string>,
      ...(data ? { data } : {}),
    });
    const text = await res.text();
    const body = text === '' ? undefined : JSON.parse(text);
    expect(
      adminContract.problems({
        method,
        path: new URL(res.url()).pathname,
        status: res.status(),
        contentType: res.headers()['content-type'] ?? null,
        body,
      }),
      `${method} ${path} ${res.status()}`,
    ).toEqual([]);
    return { status: res.status(), body };
  };
  const list = '/v1/admin/block-list';
  expect((await call('GET', list)).status).toBe(200);
  // New on the list: 201; already there: 200.
  expect((await call('PUT', `${list}/emails/a%40example.com`)).status).toBe(
    201,
  );
  expect((await call('PUT', `${list}/emails/a%40example.com`)).status).toBe(
    200,
  );
  expect((await call('PUT', `${list}/emails/not-an-email`)).status).toBe(400);
  expect(
    (
      await call('PUT', `${list}/ips/203.0.113.7`, admin, {
        note: 'Advert stories',
      })
    ).status,
  ).toBe(201);
  expect((await call('PUT', `${list}/ips/nope`)).status).toBe(400);
  expect(
    (
      await call('PATCH', `${list}/emails/a%40example.com`, admin, {
        note: 'Same sender',
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await call('PATCH', `${list}/emails/b%40example.com`, admin, {
        note: 'x',
      })
    ).status,
  ).toBe(404);
  expect((await call('GET', list)).status).toBe(200);
  expect((await call('DELETE', `${list}/ips/203.0.113.7`)).status).toBe(204);
  expect((await call('DELETE', `${list}/emails/a%40example.com`)).status).toBe(
    204,
  );
  expect(
    (
      await call('GET', list, {
        authorization: `Bearer ${fixtureToken('contract')}`,
      })
    ).status,
  ).toBe(403);
});

// project#384: the stub api-admin's AI check (/admin/ai-check) answers as api-admin.yaml says.
test('the stub api-admin’s AI check fits the contract', async ({ request }) => {
  const suffix = Date.now();
  const call = async (
    who: string,
    method: 'GET' | 'POST',
    path: string,
    data?: unknown,
  ) => {
    const res = await request.fetch(`${STUB_USER_URL}${path}`, {
      method,
      headers: { authorization: `Bearer ${fixtureToken(`${who}-${suffix}`)}` },
      data,
    });
    const body = JSON.parse(await res.text());
    expect(
      adminContract.problems({
        method,
        path: path.split('?')[0],
        status: res.status(),
        contentType: res.headers()['content-type'] ?? null,
        body,
      }),
      `${who} ${method} ${path} ${res.status()}`,
    ).toEqual([]);
    return { status: res.status(), body };
  };
  const configs = '/v1/admin/rating-configs';
  const again = '/v1/moderation/stories/mod_written/ai-check';
  const { body: live } = await call('admin-ai', 'GET', `${configs}/current`);
  expect(live.version).toBe(2);
  await call('moderator-ai', 'GET', `${configs}/current`);
  await call('admin-ai', 'GET', configs);
  await call('admin-ai', 'GET', `${configs}/${live.id}`);
  await call('admin-ai', 'GET', `${configs}/${live.id}/test-results`);
  expect(
    (await call('admin-ai', 'GET', `${configs}/no_such/test-results`)).status,
  ).toBe(404);
  const words = {
    systemPrompt: 'Nine paper boats.',
    areas: [{ title: 'Area one', guidance: '' }],
    principlesVersion: 1,
  };
  const draft = await call('admin-ai', 'POST', configs, {
    ...words,
    version: null,
  });
  expect(draft.status).toBe(201);
  const check = await call(
    'admin-ai',
    'POST',
    `${configs}/${draft.body.id}/checks`,
    { subject: { kind: 'testStory', id: 'ts_kettle' } },
  );
  expect(check.status).toBe(202);
  const rating = `/v1/admin/ratings/${check.body.ratingId}`;
  expect((await call('admin-ai', 'GET', rating)).status).toBe(404);
  expect((await call('admin-ai', 'GET', rating)).status).toBe(200);
  expect((await call('moderator-ai', 'POST', again)).status).toBe(202);
  const test = `${configs}/${live.id}/test-run`;
  for (const set of ['working', 'heldBack']) {
    expect((await call('admin-ai', 'POST', test, { set })).status).toBe(202);
    expect((await call('admin-ai', 'POST', test, { set })).body.code).toBe(
      'test_run_in_progress',
    );
  }
  // Nothing of either set yet, half of it, then all of it.
  for (const finished of [undefined, false, true]) {
    const { body } = await call(
      'admin-ai',
      'GET',
      `${configs}/${live.id}/test-results`,
    );
    expect(body.run?.finished).toBe(finished);
    expect(body.finalCheck?.run.finished).toBe(finished);
  }
  for (const version of [2, 3])
    expect(
      (await call('admin-ai', 'POST', configs, { ...words, version })).status,
    ).toBe(version === 3 ? 201 : 409);
  expect(
    (await call('moderator-ai', 'POST', configs, { ...words, version: 3 }))
      .status,
  ).toBe(403);
  expect(
    (await call('admin-ai-none', 'GET', `${configs}/current`)).body.code,
  ).toBe('no_configuration');
  expect((await call('admin-ai-off', 'POST', again)).body.code).toBe(
    'ai_check_off',
  );
});

// project#393: the stub api-admin's AI Test Dataset (/admin/ai-test-dataset) answers as api-admin.yaml says.
test('the stub api-admin’s AI Test Dataset fits the contract', async ({
  request,
}) => {
  const list = '/v1/admin/rating-test-stories';
  const call = async (
    who: string,
    method: 'GET' | 'PATCH',
    path: string,
    { body, ...headers }: { body?: string } & Record<string, string> = {},
  ) => {
    const res = await request.fetch(`${STUB_USER_URL}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${fixtureToken(who)}`,
        'content-type': 'application/merge-patch+json',
        ...headers,
      },
      data: body,
    });
    const answer = JSON.parse(await res.text());
    expect(
      adminContract.problems({
        method,
        path,
        status: res.status(),
        contentType: res.headers()['content-type'] ?? null,
        body: answer,
      }),
      `${who} ${method} ${path} ${res.status()}`,
    ).toEqual([]);
    return { status: res.status(), body: answer };
  };
  const who = `moderator-ai-many-${Date.now()}`;
  const { data } = (await call(who, 'GET', list)).body;
  expect(data).toHaveLength(100);
  for (const { id } of data.slice(0, 3))
    await call(who, 'GET', `${list}/${id}`);
  const ratings = (id: string) => call(who, 'GET', `${list}/${id}/ratings`);
  expect((await ratings(data[0].id)).body.data).toHaveLength(12);
  expect((await ratings(data[99].id)).body.code).toBe('test_story_held_back');
  expect((await ratings('no_such')).status).toBe(404);
  const path = `${list}/${data[0].id}`;
  const note = JSON.stringify({ expectedNote: 'Nonsense.' });
  const save = (body: string, headers: Record<string, string> = {}) =>
    call(who, 'PATCH', path, { 'if-match': '"1"', body, ...headers });
  for (const body of [
    '{}',
    '{"title":"x"}',
    '{"expected":{"min":101}}',
    '{"expected":{"min":80,"max":20}}',
    '{"expectedNote":" "}',
    JSON.stringify({ expectedNote: 'x'.repeat(501) }),
  ])
    expect((await save(body)).status, body.slice(0, 40)).toBe(400);
  expect(
    (await save(note, { 'content-type': 'application/json' })).status,
  ).toBe(400);
  expect((await call(who, 'PATCH', path, { body: note })).status).toBe(428);
  expect((await save(note)).body).toEqual({ id: data[0].id, version: 2 });
  expect((await save(note)).body.code).toBe('stale_version');
  expect((await call(who, 'GET', `${list}/no_such`)).status).toBe(404);
  expect((await call('user', 'GET', list)).status).toBe(403);
});

test('the stub api-admin’s read of whether the AI check is on fits the contract', async ({
  request,
}) => {
  const path = '/v1/admin/ai-check';
  const read = async (session: string, headers: object = {}) => {
    const res = await request.get(`${STUB_USER_URL}${path}`, {
      headers: {
        authorization: `Bearer ${fixtureToken(`${session}-contract${Date.now()}`)}`,
        ...headers,
      },
    });
    const text = await res.text();
    const body = text === '' ? undefined : JSON.parse(text);
    expect(
      adminContract.problems({
        method: 'GET',
        path,
        status: res.status(),
        contentType: res.headers()['content-type'] ?? null,
        body,
      }),
      session,
    ).toEqual([]);
    return { status: res.status(), body, etag: res.headers()['etag'] };
  };
  for (const [session, submitted, tests] of [
    ['moderator-ai-check', true, true],
    ['admin-ai-check', true, true],
    ['moderator-ai-check-off', false, true],
    ['admin', false, false],
    ['admin-ai', true, true],
    ['admin-ai-off', false, false],
    ['admin-ai-tests-only', false, true],
  ] as const) {
    const { status, body, etag } = await read(session);
    expect(status).toBe(200);
    expect(body, session).toEqual({
      ratesSubmittedStories: submitted,
      ratesTestStories: tests,
    });
    expect((await read(session, { 'if-none-match': etag })).status).toBe(304);
  }
  expect((await read('user')).status).toBe(403);
  const signedOut = await request.get(`${STUB_USER_URL}${path}`);
  expect(signedOut.status()).toBe(401);
});
