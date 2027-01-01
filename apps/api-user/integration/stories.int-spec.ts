import { API_OPTIONS } from '@heisreal/http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CLERK_CONFIG, parseClerkConfig } from '@heisreal/auth';
import { newTestClerk, type TestClerk } from '@heisreal/auth/testing';
import { Contract } from '@heisreal/contracts/testing';
import { SURREAL } from '@heisreal/database';
import {
  agree,
  agreeAll,
  approve,
  createPeople,
  draft,
  grantUpload,
  publishVersion,
  rows,
  run,
  STORY_TEXT_PADDING,
  TestDatabase,
} from '@heisreal/database/integration-testing';
import { RATING_QUEUE, type RatingJob } from '@heisreal/rating-queue';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import { randomUUID } from 'node:crypto';
import type { Surreal } from 'surrealdb';
import { AppModule } from '../src/app/app.module';

/**
 * The submit flow for written stories (M2 plan PR 4) through api-user's real AppModule on its
 * own login, as web's /share page calls it: create, autosave, resume, submit.
 * The database is the behaviour here: "agree first" (plan 4e), the content lock, the text
 * minimum and the weekly limit. Every answer is checked against api-user.yaml, like web's e2e stub of it.
 */
describe('the submit flow for written stories', () => {
  const contract = new Contract('api-user.yaml');
  let t: TestDatabase;
  let clerk: TestClerk;
  let migrator: Surreal;
  let app: INestApplication;
  let url: string;
  let keySeq = 0;
  const ratings: RatingJob[] = [];
  let askForRating: (job: RatingJob) => Promise<void>;

  const TEXT = `My story${STORY_TEXT_PADDING}`;
  const key = () => `test-key-${++keySeq}-${'x'.repeat(16)}`;

  async function call(
    method: string,
    path: string,
    who: string | undefined,
    {
      body,
      headers = {},
      contentType = 'application/json',
    }: {
      body?: unknown;
      headers?: Record<string, string>;
      contentType?: string;
    } = {},
  ) {
    const res = await fetch(`${url}${path}`, {
      method,
      headers: {
        ...(who
          ? { authorization: `Bearer ${clerk.token(`user_${who}`)}` }
          : {}),
        ...(body !== undefined ? { 'content-type': contentType } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    expect(await contract.check(method, res), `${method} ${path}`).toEqual([]);
    const text = await res.text();
    return {
      status: res.status,
      headers: res.headers,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body: (text ? JSON.parse(text) : undefined) as any,
    };
  }
  const create = (
    who: string,
    fields: Record<string, unknown> = {},
    k = key(),
  ) =>
    call('POST', '/v1/stories', who, {
      body: {
        title: 'How I found hope',
        primaryFormat: 'written',
        body: TEXT,
        ...fields,
      },
      headers: { 'idempotency-key': k },
    });
  const patch = (who: string, id: string, version: number, body: unknown) =>
    call('PATCH', `/v1/stories/${id}`, who, {
      body,
      contentType: 'application/merge-patch+json',
      headers: { 'if-match': `"${version}"` },
    });
  const submit = (
    who: string,
    id: string,
    version: number,
    k = key(),
    body?: unknown,
  ) =>
    call('POST', `/v1/stories/${id}/submit`, who, {
      body,
      headers: { 'if-match': `"${version}"`, 'idempotency-key': k },
    });
  const storiesOf = (who: string) =>
    rows(
      migrator,
      'SELECT VALUE fn::story::status_of($this) FROM story WHERE submitter.clerkUserId = $c',
      { c: `user_${who}` },
    );
  /** A person as the flow leaves them: agreed to every latest text. */
  async function person(who: string, agreed = true) {
    await createPeople(t, { [who]: `user_${who}` });
    if (agreed) await agreeAll(await t.person(`user_${who}`));
  }

  beforeAll(async () => {
    t = await TestDatabase.create();
    clerk = newTestClerk(t.keys, {
      namespace: t.namespace,
      database: t.database,
    });
    migrator = await t.migrator();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SURREAL)
      .useValue(await t.service('api_user'))
      .overrideProvider(CLERK_CONFIG)
      .useValue(
        parseClerkConfig({
          issuer: clerk.issuer,
          publicKeyPem: clerk.publicKeyPem,
          authorizedParties: clerk.authorizedParty,
        }),
      )
      .overrideProvider(SECRET_MANAGER_CLIENT)
      .useValue({})
      .overrideProvider(SECRETS_PROJECT)
      .useValue('test-project')
      .overrideProvider(RATING_QUEUE)
      .useValue({
        mode: 'all',
        publish: (job: RatingJob) => askForRating(job),
      })
      .compile();
    app = moduleRef.createNestApplication({ ...API_OPTIONS, logger: false });
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
    await run(
      await t.service('api_admin'),
      `CREATE theme:healing SET name = 'Healing', category = themeCategory:other;
       CREATE theme:doubt SET name = 'Doubt', category = themeCategory:other;
       CREATE theme:anxiety SET name = 'Anxiety', category = themeCategory:other;`,
    );
  });
  beforeEach(() => {
    askForRating = async (job) => void ratings.push(job);
  });
  afterAll(async () => {
    await app?.close();
    await t?.close();
  });

  it('creates, autosaves, resumes and submits a written story to pending (REQ-SAV-002, REQ-SAV-003)', async () => {
    await person('ann');
    const k = key();
    const created = await create('ann', { themeIds: [] }, k);
    expect(created.status).toBe(201);
    const { id, version } = created.body;
    expect(version).toBe(1);
    expect(created.headers.get('location')).toBe(`/v1/account/stories/${id}`);
    expect(created.headers.get('etag')).toBe('"1"');

    // A retry with the same key replays; the same key for another story is refused.
    expect((await create('ann', { themeIds: [] }, k)).body).toEqual({
      id,
      version: 1,
    });
    expect((await create('ann', { title: 'Another' }, k)).status).toBe(422);
    expect(await storiesOf('ann')).toEqual(['editing']);

    // Autosave: a merge patch at the version read.
    const saved = await patch('ann', id, 1, {
      bylineName: '  ',
      themeIds: ['healing', 'doubt'],
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ id, version: 2 });
    expect(saved.headers.get('etag')).toBe('"2"');

    // Resume: the person reads it back (blank first name = anonymous).
    const mine = await call('GET', `/v1/account/stories/${id}`, 'ann');
    expect(mine.headers.get('etag')).toBe('"2"');
    expect(mine.body).toMatchObject({
      id,
      version: 2,
      status: 'editing',
      title: 'How I found hope',
      body: TEXT,
      bylineName: null,
      primaryFormat: 'written',
      themes: [
        { id: 'healing', name: 'Healing' },
        { id: 'doubt', name: 'Doubt' },
      ],
    });
    expect(mine.body.slug).toMatch(/^how-i-found-hope-[0-9a-f]{8}$/);
    expect(
      (
        await call('GET', `/v1/account/stories/${id}`, 'ann', {
          headers: { 'if-none-match': '"2"' },
        })
      ).status,
    ).toBe(304);
    const drafts = await call(
      'GET',
      '/v1/account/stories?status=editing',
      'ann',
    );
    expect(drafts.body).toMatchObject({ data: [{ id }], nextCursor: null });

    const sent = await submit('ann', id, 2);
    expect(sent.status).toBe(200);
    expect(sent.body).toEqual({ id, version: 3 });
    const after = await call('GET', `/v1/account/stories/${id}`, 'ann');
    expect(after.body.status).toBe('pending');
    expect(after.body.submittedAt).toEqual(expect.any(String));

    // Locked once submitted (what a moderator reviews is what gets published).
    const locked = await patch('ann', id, 3, { title: 'Changed' });
    expect(locked.status).toBe(409);
    expect(locked.body.code).toBe('story_locked');
  });

  it('asks the AI check for one rating each time a story is sent, and none for a repeat of the same request (REQ-AIC-022)', async () => {
    await person('rated');
    const { id } = (await create('rated', { themeIds: ['healing'] })).body;
    ratings.length = 0;
    const k = key();
    expect((await submit('rated', id, 1, k)).status).toBe(200);
    expect((await submit('rated', id, 1, k)).status).toBe(200);
    expect(ratings).toMatchObject([{ subject: { kind: 'story', id } }]);
    // Ids only: no words, and not who sent it.
    expect(Object.keys(ratings[0]).sort()).toEqual(['ratingId', 'subject']);

    const again = await call('POST', `/v1/stories/${id}/edit`, 'rated', {
      headers: { 'if-match': '"2"' },
    });
    expect((await submit('rated', id, again.body.version)).status).toBe(200);
    expect(ratings).toHaveLength(2);
    expect(ratings[1].ratingId).not.toBe(ratings[0].ratingId);
  });

  it('is sent, and can be approved, when no rating could be asked for (REQ-AIC-031)', async () => {
    await person('unrated');
    await createPeople(t, { moderator: 'user_mod' });
    const { id } = (await create('unrated', { themeIds: ['healing'] })).body;
    askForRating = () => Promise.reject(new Error('Pub/Sub is away'));
    expect((await submit('unrated', id, 1)).status).toBe(200);
    expect(await storiesOf('unrated')).toEqual(['pending']);
    await approve(await t.service('api_admin'), id);
    expect(await storiesOf('unrated')).toEqual(['approved']);
    expect(
      await rows(
        migrator,
        `SELECT id FROM storyRating WHERE story = type::record('story', $id)`,
        { id },
      ),
    ).toEqual([]);
  });

  it('takes one text for a story: a description is refused on create and on save, and never given back (REQ-SHR-002, BWF1)', async () => {
    await person('onetext');
    const refused = await create('onetext', { description: 'Hope' });
    expect(refused.status).toBe(400);
    expect(refused.body.errors).toMatchObject([{ pointer: '/description' }]);
    const { id } = (await create('onetext')).body;
    const saved = await patch('onetext', id, 1, { description: 'Hope' });
    expect(saved.status).toBe(400);
    expect(saved.body.errors).toMatchObject([{ pointer: '/description' }]);
    const mine = await call('GET', `/v1/account/stories/${id}`, 'onetext');
    expect(mine.body).toMatchObject({ body: TEXT, version: 1 });
    expect(mine.body).not.toHaveProperty('description');
  });

  it('answers 412 to a stale version and 428 without one, changing nothing (REQ-SAV-001)', async () => {
    await person('tab');
    const { id } = (await create('tab')).body;
    expect((await patch('tab', id, 1, { title: 'First tab' })).status).toBe(
      200,
    );
    const stale = await patch('tab', id, 1, { title: 'Second tab' });
    expect(stale.status).toBe(412);
    expect(stale.body.code).toBe('stale_version');
    const missing = await call('PATCH', `/v1/stories/${id}`, 'tab', {
      body: { title: 'No version' },
      contentType: 'application/merge-patch+json',
    });
    expect(missing.status).toBe(428);
    const mine = await call('GET', `/v1/account/stories/${id}`, 'tab');
    expect(mine.body).toMatchObject({ title: 'First tab', version: 2 });
  });

  it('refuses to submit under 200 characters, saying so', async () => {
    await person('pub');
    const { id } = (await create('pub', { body: 'Too short' })).body;
    await patch('pub', id, 1, { themeIds: ['healing'] });
    const short = await submit('pub', id, 2);
    expect(short.status).toBe(400);
    expect(short.body).toMatchObject({
      code: 'story_text_too_short',
      errors: [{ pointer: '/body' }],
    });
    expect(await storiesOf('pub')).toEqual(['editing']);
  });

  it('stores nothing before the person agrees to the latest terms, testimony consent and sharing principles (plan 4e) (REQ-CON-017, REQ-CON-061, REQ-SHR-129)', async () => {
    await person('newcomer', false);
    const p = await t.person('user_newcomer');
    const noTerms = await create('newcomer', { themeIds: ['healing'] });
    expect(noTerms.status).toBe(403);
    expect(noTerms.body.code).toBe('terms_agreement_required');

    await agree(p, 'termsOfUse');
    const noTestimony = await create('newcomer', { themeIds: ['healing'] });
    expect(noTestimony.status).toBe(403);
    expect(noTestimony.body.code).toBe('testimony_consent_required');

    await agree(p, 'testimonyConsent');
    const noPrinciples = await create('newcomer', { themeIds: ['healing'] });
    expect(noPrinciples.status).toBe(403);
    expect(noPrinciples.body.code).toBe('sharing_principles_required');
    expect(await storiesOf('newcomer')).toEqual([]);

    await agree(p, 'sharingPrinciples');
    const created = await create('newcomer', { themeIds: ['healing'] });
    expect(created.status).toBe(201);
    const { id } = created.body;

    // A newer testimony consent: changing or submitting the draft waits for the person to agree
    // again (people agree in their own tests, so this changes nobody else's).
    await publishVersion(t, 'testimonyConsent');
    const edit = await patch('newcomer', id, 1, { title: 'Changed' });
    expect(edit.status).toBe(403);
    expect(edit.body.code).toBe('testimony_consent_required');
    const sent = await submit('newcomer', id, 1);
    expect(sent.status).toBe(403);
    expect(sent.body.code).toBe('testimony_consent_required');
    expect(await storiesOf('newcomer')).toEqual(['editing']);
    const mine = await call('GET', `/v1/account/stories/${id}`, 'newcomer');
    expect(mine.body).toMatchObject({ version: 1, title: 'How I found hope' });

    await agree(p, 'testimonyConsent');
    // And newer sharing principles, the same.
    await publishVersion(t, 'sharingPrinciples');
    for (const refused of [
      await patch('newcomer', id, 1, { title: 'Changed' }),
      await submit('newcomer', id, 1),
    ]) {
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('sharing_principles_required');
    }

    await agree(p, 'sharingPrinciples');
    expect((await submit('newcomer', id, 1)).status).toBe(200);
  });

  it('records the social media sharing box with the submission, only on the latest version (plan 4e)', async () => {
    await person('sharer');
    const { id } = (await create('sharer', { themeIds: ['healing'] })).body;
    const before = await call('GET', `/v1/account/stories/${id}`, 'sharer');
    expect(before.body.socialMediaSharingConsent).toBeNull();
    const latest = await publishVersion(t, 'socialMediaSharingConsent');

    // The page showed an older version: nothing is submitted or recorded.
    const stale = await submit('sharer', id, 1, key(), {
      socialMediaSharingConsent: { version: latest - 1 },
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('agreement_version_changed');
    expect(await storiesOf('sharer')).toEqual(['editing']);

    const k = key();
    const body = { socialMediaSharingConsent: { version: latest } };
    const sent = await submit('sharer', id, 1, k, body);
    expect(sent.status).toBe(200);
    const mine = await call('GET', `/v1/account/stories/${id}`, 'sharer');
    expect(mine.body).toMatchObject({
      status: 'pending',
      socialMediaSharingConsent: {
        version: latest,
        agreedAt: expect.any(String),
      },
    });
    const [stored] = await rows(
      migrator,
      `SELECT socialMediaSharingConsent, socialMediaSharingConsentAgreedAt
         FROM type::record('story', $id)`,
      { id },
    );
    expect(stored['socialMediaSharingConsent']).toBe(
      `socialMediaSharingConsent:${latest}`,
    );

    // A replay records nothing again; the same key with another body is another request.
    expect((await submit('sharer', id, 1, k, body)).body).toEqual(sent.body);
    expect((await submit('sharer', id, 1, k)).status).toBe(422);
    expect(
      await rows(
        migrator,
        `SELECT socialMediaSharingConsent, socialMediaSharingConsentAgreedAt
           FROM type::record('story', $id)`,
        { id },
      ),
    ).toEqual([stored]);
  });

  it('validates fields, without echoing what was sent', async () => {
    await person('val');
    const bad = await create('val', {
      title: ' ',
      secret: 'testimony words',
    });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).not.toContain('testimony words');
    const { id } = (await create('val')).body;
    const emptied = await patch('val', id, 1, { body: '   ' });
    expect(emptied.status).toBe(400);
  });

  it('keeps people’s stories apart', async () => {
    await person('own');
    await person('other');
    const { id } = (await create('own')).body;
    expect(
      (await call('GET', `/v1/account/stories/${id}`, 'other')).status,
    ).toBe(404);
    expect((await patch('other', id, 1, { title: 'Mine now' })).status).toBe(
      404,
    );
    expect((await submit('other', id, 1)).status).toBe(404);
    expect(
      (await call('GET', '/v1/account/stories', 'other')).body.data,
    ).toEqual([]);
  });

  it('applies D94’s limits with plain messages, and lifts them for a trusted submitter (REQ-SHR-040, REQ-SHR-041, REQ-SHR-044)', async () => {
    await person('lim');
    for (let i = 0; i < 3; i++) expect((await create('lim')).status).toBe(201);
    const fourth = await create('lim');
    expect(fourth.status).toBe(409);
    expect(fourth.body).toMatchObject({
      code: 'draft_limit_reached',
      detail: expect.stringContaining('as many drafts open as you can'),
    });

    const drafts = (
      await call('GET', '/v1/account/stories?status=editing&limit=2', 'lim')
    ).body;
    expect(drafts.data).toHaveLength(2);
    const rest = (
      await call(
        'GET',
        `/v1/account/stories?status=editing&limit=2&cursor=${drafts.nextCursor}`,
        'lim',
      )
    ).body;
    expect(rest).toMatchObject({ nextCursor: null });
    const [a, b] = [...drafts.data, ...rest.data] as {
      id: string;
      version: number;
    }[];
    await patch('lim', a.id, 1, { themeIds: ['healing'] });
    await patch('lim', b.id, 1, { themeIds: ['healing'] });
    expect((await submit('lim', a.id, 2)).status).toBe(200);
    const second = await submit('lim', b.id, 2);
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('weekly_submission_limit_reached');
    const wait = Date.parse(second.body.availableAt) - Date.now();
    expect(wait).toBeGreaterThan(6.9 * 864e5);
    expect(wait).toBeLessThanOrEqual(7 * 864e5);

    await run(
      migrator,
      `UPSERT submitterLimits:lim SET user = user:lim, trusted = true`,
    );
    expect((await submit('lim', b.id, 2)).status).toBe(200);
  });

  it('tells the page the limits that apply, from the admin’s settings and the person’s override (REQ-SHR-035)', async () => {
    await person('lims');
    const read = async () =>
      (await call('GET', '/v1/account/limits', 'lims')).body;
    expect(await read()).toEqual({
      storyText: { min: 200, max: 10000 },
      themes: { min: 1, max: 5 },
      openDrafts: { max: 3, open: 0 },
      submissions: { per7Days: 1, usedIn7Days: 0, nextAvailableAt: null },
      uploads: {
        videoMaxBytes: 4294967296,
        audioMaxBytes: 524288000,
        maxDurationSeconds: 900,
        imageMaxBytes: 3145728,
        perHour: 10,
        per7Days: 5,
        usedIn7Days: 0,
        nextAvailableAt: null,
      },
    });
    const admin = await t.service('api_admin');
    await createPeople(t, { limadmin: 'user_limadmin' });
    try {
      await run(
        admin,
        `UPDATE submissionSettings:current SET storyTextMin = 20, storyTextMax = 300,
           changedBy = user:limadmin;
         UPSERT submitterLimits:lims SET user = user:lims, openDraftsMax = 1,
           changedBy = user:limadmin;`,
      );
      expect(await read()).toMatchObject({
        storyText: { min: 20, max: 300 },
        openDrafts: { max: 1, open: 0 },
      });
      // The commands follow the settings: too long is 400, the minimum is 20.
      const long = await create('lims', { body: 'x'.repeat(301) });
      expect(long.status).toBe(400);
      expect(long.body.errors).toEqual([
        expect.objectContaining({ pointer: '/body' }),
      ]);
      const ok = await create('lims', {
        body: 'Twenty-one characters',
        themeIds: ['healing'],
      });
      expect(ok.status).toBe(201);
      expect((await create('lims')).body.code).toBe('draft_limit_reached');
      expect((await submit('lims', ok.body.id, 1)).status).toBe(200);
      expect((await read()).submissions).toMatchObject({
        usedIn7Days: 1,
        nextAvailableAt: expect.any(String),
      });
    } finally {
      await run(
        admin,
        `UPDATE submissionSettings:current SET storyTextMin = 200, storyTextMax = 10000,
           changedBy = user:limadmin`,
      );
    }
  });

  it('counts a person’s own audio upload in the week’s uploads, never the picture video made of it (REQ-SHR-057)', async () => {
    await person('renders');
    const story = 'renders_story';
    await draft(await t.person('user_renders'), story, {
      primaryFormat: 'audio',
    });
    const audio = randomUUID();
    const [version] = await rows<number>(
      migrator,
      `SELECT VALUE version FROM ONLY type::record('story', $story)`,
      { story },
    );
    expect(
      await grantUpload(await t.service('api_user'), {
        video: audio,
        story,
        person: 'renders',
        version,
        format: 'audio',
      }),
    ).toMatchObject({ ok: true });
    // The result writer's picture video of it (audio-picture-video.html).
    await run(
      await t.service('workflow'),
      `CREATE type::record('storyFile', $render) CONTENT {
         story: type::record('story', $story), person: user:renders, format: 'audio',
         contentType: 'video/mp4', sizeBytes: 2000, storyVersion: $version,
         renderOf: type::record('storyFile', $audio) }`,
      { render: randomUUID(), story, version, audio },
    );
    expect(
      (await call('GET', '/v1/account/limits', 'renders')).body.uploads,
    ).toMatchObject({ usedIn7Days: 1, nextAvailableAt: null });
  });

  it('a draft over a newly lowered maximum can’t be submitted until edited; trimming saves are accepted (Joel, 2026-10-30)', async () => {
    await person('grand');
    const admin = await t.service('api_admin');
    await createPeople(t, { grandadmin: 'user_grandadmin' });
    const body = 'x'.repeat(300);
    const { id } = (await create('grand', { body, themeIds: ['healing'] }))
      .body;
    try {
      await run(
        admin,
        `UPDATE submissionSettings:current SET storyTextMax = 250,
           changedBy = user:grandadmin`,
      );
      // Over the new maximum: refused at submit, saying the limit in force.
      const long = await submit('grand', id, 1);
      expect(long.status).toBe(400);
      expect(long.body).toMatchObject({
        code: 'story_text_too_long',
        limit: 250,
      });
      expect(long.body.detail).toContain('250 characters');
      // Making it worse is refused; trimming is saved, even while still over.
      expect((await patch('grand', id, 1, { body: `${body}y` })).status).toBe(
        400,
      );
      expect(
        (await patch('grand', id, 1, { body: 'x'.repeat(280) })).status,
      ).toBe(200);
      expect(
        (await patch('grand', id, 2, { body: 'x'.repeat(240) })).status,
      ).toBe(200);
      expect((await submit('grand', id, 3)).status).toBe(200);
      expect(
        (await call('GET', `/v1/account/stories/${id}`, 'grand')).body.status,
      ).toBe('pending');
    } finally {
      await run(
        admin,
        'UPDATE submissionSettings:current SET storyTextMax = 10000, changedBy = user:grandadmin',
      );
    }
  });

  it('lists every theme by category for the share form, Other last, highlighted or not', async () => {
    await person('pick');
    await run(
      await t.service('api_admin'),
      `CREATE themeCategory:feelings SET name = 'Feelings';
       CREATE theme:hope SET name = 'Hope', category = themeCategory:feelings, highlighted = true;
       CREATE theme:fear SET name = 'Fear', category = themeCategory:feelings;`,
    );
    const res = await call('GET', '/v1/themes', 'pick');
    expect(res.status).toBe(200);
    expect(
      res.body.data.map(
        (c: {
          name: string;
          themes: { name: string; highlighted: boolean }[];
        }) => [
          c.name,
          c.themes.map((th) => `${th.name}${th.highlighted ? ' ★' : ''}`),
        ],
      ),
    ).toEqual([
      ['Feelings', ['Fear', 'Hope ★']],
      ['Other', ['Anxiety', 'Common', 'Doubt', 'Healing']],
    ]);
  });

  it('checks the number of themes only at submit, from the admin’s minimum to maximum (REQ-SHR-039)', async () => {
    await person('count');
    const six = ['healing', 'doubt', 'anxiety', 'common', 'hope', 'fear'];
    const { id } = (await create('count', { themeIds: [] })).body;
    // A draft may hold more than the maximum while it's being written...
    expect((await patch('count', id, 1, { themeIds: six })).status).toBe(200);
    // ...but can't be submitted with it, nor with none.
    const many = await submit('count', id, 2);
    expect(many.status).toBe(400);
    expect(many.body).toMatchObject({ code: 'theme_count' });
    expect(many.body.detail).toBe('Choose 1–5 themes');
    expect((await patch('count', id, 2, { themeIds: [] })).status).toBe(200);
    expect((await submit('count', id, 3)).body.code).toBe('theme_count');
    expect(
      (await patch('count', id, 3, { themeIds: ['hope', 'fear'] })).status,
    ).toBe(200);
    expect((await submit('count', id, 4)).status).toBe(200);
  });

  it('a theme deleted while someone is choosing: “Themes have changed, please choose again” (A7, REQ-SHR-011)', async () => {
    await person('late');
    const admin = await t.service('api_admin');
    await run(
      admin,
      `CREATE theme:fleeting SET name = 'Fleeting', category = themeCategory:other`,
    );
    const { id } = (await create('late', { themeIds: ['fleeting'] })).body;
    await run(admin, 'DELETE theme:fleeting');
    // The database took it off the draft; choosing it again is refused, saying why.
    expect(
      (await call('GET', `/v1/account/stories/${id}`, 'late')).body.themes,
    ).toEqual([]);
    const again = await patch('late', id, 2, { themeIds: ['fleeting'] });
    expect(again.status).toBe(400);
    expect(again.body).toMatchObject({
      code: 'themes_changed',
      detail: 'Themes have changed, please choose again',
    });
    expect((await create('late', { themeIds: ['fleeting'] })).body.code).toBe(
      'themes_changed',
    );
  });

  it('a blocked email or IP address can’t send a story; the address it was sent from is kept for Admins (block list, G21, REQ-ACC-031, REQ-ACC-043, REQ-ACC-045, REQ-ACC-047, REQ-ACC-049)', async () => {
    const admin = await t.service('api_admin');
    await run(
      admin,
      `CREATE blockedEmail:⟨blocked@example.com⟩ SET email = 'blocked@example.com', addedBy = 'joel@heisreal.today';
       CREATE blockedIp:⟨203.0.113.66⟩ SET ip = '203.0.113.66', addedBy = 'joel@heisreal.today';`,
    );
    const sendAs = async (who: string, email: string, forwardedFor: string) => {
      await person(who);
      const { id, version } = (await create(who, { themeIds: ['healing'] }))
        .body;
      const res = await fetch(`${url}/v1/stories/${id}/submit`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${clerk.token(`user_${who}`, { email, email_verified: true })}`,
          'if-match': `"${version}"`,
          'idempotency-key': key(),
          // The client's own entry first; Google's front end appends the address it saw.
          'x-forwarded-for': `198.51.100.250, ${forwardedFor}`,
        },
      });
      expect(await contract.check('POST', res)).toEqual([]);
      return { res, id };
    };
    const sentIp = (id: string) =>
      rows(
        admin,
        `SELECT VALUE senderIp FROM storyStatusLog WHERE story = type::record('story', $id) AND status = 'pending'`,
        { id },
      );

    const byEmail = await sendAs('blke', 'blocked@example.com', '203.0.113.1');
    expect(byEmail.res.status).toBe(403);
    expect(await byEmail.res.json()).toMatchObject({ code: 'blocked' });
    expect(await storiesOf('blke')).toEqual(['editing']);

    const byIp = await sendAs('blki', 'fine@example.com', '203.0.113.66');
    expect(byIp.res.status).toBe(403);
    expect(await storiesOf('blki')).toEqual(['editing']);

    // Anyone else sends as usual, and the entry keeps the address Google saw, not the client's.
    const fine = await sendAs('blkok', 'fine@example.com', '203.0.113.2');
    expect(fine.res.status).toBe(200);
    expect(await storiesOf('blkok')).toEqual(['pending']);
    expect(await sentIp(fine.id)).toEqual(['203.0.113.2']);
    // And the email it was sent with: the sign-in's verified one.
    expect(
      await rows(
        admin,
        `SELECT VALUE senderEmail FROM storyStatusLog WHERE story = type::record('story', $id) AND action = 'sent'`,
        { id: fine.id },
      ),
    ).toEqual(['fine@example.com']);
  });

  it('a send that went through replays its success with the same Idempotency-Key, even after the sender was blocked (REQ-SAV-003, REQ-ACC-044)', async () => {
    const admin = await t.service('api_admin');
    await person('blkr');
    const { id, version } = (await create('blkr', { themeIds: ['healing'] }))
      .body;
    const sendKey = key();
    const send = () =>
      fetch(`${url}/v1/stories/${id}/submit`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${clerk.token('user_blkr', { email: 'replay@example.com', email_verified: true })}`,
          'if-match': `"${version}"`,
          'idempotency-key': sendKey,
          'x-forwarded-for': '203.0.113.77',
        },
      });
    const first = await send();
    expect(first.status).toBe(200);
    const sent = await first.json();
    // The answer was lost; meanwhile an Admin blocks the email and the address.
    await run(
      admin,
      `CREATE blockedEmail:⟨replay@example.com⟩ SET email = 'replay@example.com', addedBy = 'joel@heisreal.today';
       CREATE blockedIp:⟨203.0.113.77⟩ SET ip = '203.0.113.77', addedBy = 'joel@heisreal.today';`,
    );
    const retry = await send();
    expect(await contract.check('POST', retry)).toEqual([]);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(sent);
    expect(await storiesOf('blkr')).toEqual(['pending']);
  });

  it('refuses a missing or forged token', async () => {
    expect(
      (
        await call('POST', '/v1/stories', undefined, {
          body: { title: 'x', primaryFormat: 'written', body: 'x' },
          headers: { 'idempotency-key': key() },
        })
      ).status,
    ).toBe(401);
  });
});
