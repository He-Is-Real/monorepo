import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { CLERK_CONFIG, parseClerkConfig } from '@heisreal/auth';
import { newTestClerk, type TestClerk } from '@heisreal/auth/testing';
import { SURREAL } from '@heisreal/database';
import {
  buildWorld,
  draft,
  edit,
  failQueries,
  processed,
  run,
  statusOf,
  submit,
  TestDatabase,
} from '@heisreal/database/integration-testing';
import { API_OPTIONS, wideEvents } from '@heisreal/http';
import { LOG_SINKS, type LogSink } from '@heisreal/logging/event';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import { MediaUrls } from '@heisreal/story-cards';
import { BUNNY_STREAM } from '@heisreal/story-cards/bunny-stream';
import {
  BUNNY_CAPTIONS,
  type BunnyCaptions,
  CaptionsCallFailed,
} from '@heisreal/story-cards/captions';
import type { Surreal } from 'surrealdb';
import { AppModule } from '../src/app/app.module';
import { STORY_PICTURES } from '../src/app/moderation/story-media';

/** Bunny's captions, in memory: what each video has, every upload; `down` fails every call. */
class FakeCaptions implements BunnyCaptions {
  readonly has = new Map<string, Map<string, string>>();
  readonly uploads: { video: string; lang: string; label: string }[] = [];
  down = false;
  /** Runs while an upload is in flight, before it lands (another request racing it). */
  whileUploading: (() => Promise<void>) | null = null;
  /** The next upload lands but its reply is an error (Bunny stored it, then failed). */
  loseReply = false;
  on(video: string): string[] {
    return [...(this.has.get(video)?.keys() ?? [])].sort();
  }
  private langs(video: string) {
    const langs = this.has.get(video) ?? new Map<string, string>();
    this.has.set(video, langs);
    return langs;
  }
  async listCaptions(video: string) {
    if (this.down) throw new CaptionsCallFailed('bunny_unreachable');
    return [...this.langs(video).keys()];
  }
  async addCaptions(video: string, lang: string, label: string, vtt: string) {
    if (this.down) throw new CaptionsCallFailed('bunny_unreachable');
    this.uploads.push({ video, lang, label });
    const racing = this.whileUploading;
    this.whileUploading = null;
    await racing?.();
    this.langs(video).set(lang, vtt);
    if (this.loseReply) {
      this.loseReply = false;
      throw new CaptionsCallFailed('bunny_error');
    }
  }
  async deleteCaptions(video: string, lang: string) {
    if (this.down) throw new CaptionsCallFailed('bunny_unreachable');
    this.langs(video).delete(lang);
  }
}

const CAPTIONS = {
  language: 'en',
  vtt: 'WEBVTT\n\n00:00:00.000 --> 00:00:01.900\num, I grew up by the sea.\n',
};
const NOTE =
  'Thank you for sharing this. Could you tell us a little more about that winter?';

/**
 * TC13 to TC16 (owner 2026-12-15): a story's captions are at Bunny only while it is published.
 * api-admin's decisions, through its real AppModule on its own login, put them there (Approve,
 * Show again) or take them away (Send back, Hide, Reject), in the same request once the
 * decision is saved, and never fail the decision when Bunny does.
 */
describe('moderation: captions at Bunny follow the decision (api-admin)', () => {
  let t: TestDatabase;
  let clerk: TestClerk;
  let app: NestExpressApplication;
  let url: string;
  let migrator: Surreal;
  let workflow: Surreal;
  let ann: Surreal;
  let n = 0;
  const captions = new FakeCaptions();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const entries: Record<string, any>[] = [];
  const sink: LogSink = { write: (_severity, entry) => entries.push(entry) };
  const sinksBefore = [...LOG_SINKS];
  const MOD = { role: 'Moderator', sub: 'user_mod' };

  async function call(path: string, body?: unknown, ifMatch?: string) {
    const res = await fetch(`${url}${path}`, {
      method: body === undefined && !ifMatch ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${clerk.token(MOD.sub, { role: MOD.role })}`,
        'content-type': 'application/json',
        ...(ifMatch ? { 'if-match': ifMatch } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as any };
  }
  const tagOf = async (id: string) =>
    `"${(await call(`/v1/moderation/stories/${id}`)).body.reviewTag}"`;
  const decide = async (id: string, what: string, body: unknown = {}) =>
    call(`/v1/moderation/stories/${id}/${what}`, body, await tagOf(id));

  /**
   * Ann's video story, sent and processed (its file uploaded a day ago, so its links have run
   * out), with its captions on the file's row as the result writer writes them.
   */
  const sentVideo = async (withCaptions = true) => {
    const id = `cap_${++n}`;
    const video = randomUUID();
    await draft(ann, id, { primaryFormat: 'video', body: undefined });
    await run(
      migrator,
      `CREATE type::record('storyFile', $video) CONTENT {
         story: type::record('story', $id), person: user:ann, format: 'video',
         contentType: 'video/mp4', sizeBytes: 1000, storyVersion: 1, at: time::now() - 1d };
       UPDATE type::record('story', $id) SET mediaFile = type::record('storyFile', $video);`,
      { id, video },
    );
    await submit(ann, id);
    await processed(workflow, id);
    if (withCaptions) {
      await run(
        workflow,
        `UPDATE type::record('storyFile', $video) SET captions = $captions RETURN NONE`,
        { video, captions: CAPTIONS },
      );
    }
    return { id, video };
  };
  /** The `captions` fields of the latest decision's event on the story. */
  const captionsEvent = (id: string) =>
    entries
      .filter(
        (e) =>
          e['event'] === 'request' && e['story']?.id === id && e['captions'],
      )
      .at(-1)?.['captions'];

  beforeAll(async () => {
    t = await TestDatabase.create();
    clerk = newTestClerk(t.keys, {
      namespace: t.namespace,
      database: t.database,
    });
    ({ ann } = await buildWorld(t));
    migrator = await t.migrator();
    workflow = await t.service('workflow');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SURREAL)
      .useValue(await t.service('api_admin'))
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
      .overrideProvider(MediaUrls)
      .useValue(new MediaUrls(null))
      // Bunny Stream off: the approval's checks of the files are skipped (story-media.ts).
      .overrideProvider(BUNNY_STREAM)
      .useValue(null)
      .overrideProvider(STORY_PICTURES)
      .useValue(null)
      .overrideProvider(BUNNY_CAPTIONS)
      .useValue(captions)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      ...API_OPTIONS,
      logger: false,
    });
    LOG_SINKS.splice(0, LOG_SINKS.length, sink);
    app.use(wideEvents('api-admin'));
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });
  afterEach(() => {
    restoreReads?.();
    restoreReads = null;
  });
  beforeEach(() => {
    captions.down = false;
    captions.whileUploading = null;
    captions.loseReply = false;
    entries.length = 0;
  });
  afterAll(async () => {
    LOG_SINKS.splice(0, LOG_SINKS.length, ...sinksBefore);
    await app?.close();
    await t?.close();
  });

  it('nothing is at Bunny while the story waits for review; Approve puts its captions there and times it (REQ-TRN-022)', async () => {
    const { id, video } = await sentVideo();
    expect(captions.on(video)).toEqual([]);
    expect((await decide(id, 'approve')).status).toBe(200);
    expect(await statusOf(migrator, id)).toBe('approved');
    expect(captions.on(video)).toEqual(['en']);
    expect(captions.uploads.at(-1)).toEqual({
      video,
      lang: 'en',
      label: 'English',
    });
    // The owner's figures (TC13): every part of the change timed on the decision's event.
    expect(captionsEvent(id)).toMatchObject({
      reason: 'moderation',
      want: 'published',
      uploaded: 'en',
      outcome: 'ok',
      duration_ms: expect.any(Number),
      list_ms: expect.any(Number),
      upload_ms: expect.any(Number),
      slow: false,
    });
  });

  it('Approve deletes captions in any other language Bunny still has (REQ-TRN-022)', async () => {
    const { id, video } = await sentVideo();
    captions.has.set(video, new Map([['de', 'WEBVTT\n']]));
    expect((await decide(id, 'approve')).status).toBe(200);
    expect(captions.on(video)).toEqual(['en']);
    expect(captionsEvent(id)).toMatchObject({ deleted: ['de'] });
  });

  it('Hide takes a published story’s captions away at Bunny (REQ-TRN-022)', async () => {
    const { id, video } = await sentVideo();
    await decide(id, 'approve');
    expect(captions.on(video)).toEqual(['en']);
    expect((await decide(id, 'hide', { reason: NOTE })).status).toBe(200);
    expect(await statusOf(migrator, id)).toBe('hidden');
    expect(captions.on(video)).toEqual([]);
    expect(captionsEvent(id)).toMatchObject({
      want: 'unpublished',
      deleted: ['en'],
      delete_ms: expect.any(Number),
    });
  });

  it('a Hide saved while Approve is still uploading leaves nothing at Bunny (REQ-TRN-022)', async () => {
    const { id, video } = await sentVideo();
    // Hide is saved and finds nothing to delete before Approve's upload lands.
    captions.whileUploading = async () => {
      expect((await decide(id, 'hide', { reason: NOTE })).status).toBe(200);
    };
    expect((await decide(id, 'approve')).status).toBe(200);
    expect(await statusOf(migrator, id)).toBe('hidden');
    expect(captions.uploads.at(-1)).toMatchObject({ video, lang: 'en' });
    expect(captions.on(video)).toEqual([]);
  });

  it('a Hide saved while an upload lands but answers an error leaves nothing at Bunny (REQ-TRN-022)', async () => {
    const { id, video } = await sentVideo();
    captions.loseReply = true;
    captions.whileUploading = async () => {
      expect((await decide(id, 'hide', { reason: NOTE })).status).toBe(200);
    };
    expect((await decide(id, 'approve')).status).toBe(200);
    expect(await statusOf(migrator, id)).toBe('hidden');
    expect(captions.on(video)).toEqual([]);
  });

  /** The check after an upload can't read the file: every read of one by its video fails. */
  let restoreReads: (() => void) | null = null;
  const failCheckRead = () => {
    restoreReads = failQueries(
      app.get<Surreal>(SURREAL),
      "type::record('storyFile', $video)",
    );
  };

  it('a story that can’t be read after the upload has its captions deleted, reported as a failure with one ERROR line (REQ-TRN-022, REQ-TRN-023)', async () => {
    const { id, video } = await sentVideo();
    captions.whileUploading = async () => failCheckRead();
    expect((await decide(id, 'approve')).status).toBe(200);
    expect(captions.uploads.at(-1)).toMatchObject({ video });
    expect(captions.on(video)).toEqual([]);
    expect(captionsEvent(id)).toMatchObject({
      outcome: 'failed',
      failure_code: 'db_unavailable',
      deleted: ['en'],
    });
    expect(captionsEvent(id)).not.toHaveProperty('delete_failure_code');
    expect(entries.filter((e) => e['event'] === 'retry_limit')).toMatchObject([
      { severity: 'ERROR', retry: { what: 'captions_at_bunny', id: video } },
    ]);
  });

  it('when that delete fails too, both failures are reported (REQ-TRN-023)', async () => {
    const { id, video } = await sentVideo();
    captions.whileUploading = async () => {
      failCheckRead();
      captions.down = true;
    };
    expect((await decide(id, 'approve')).status).toBe(200);
    expect(captions.on(video)).toEqual(['en']);
    expect(captionsEvent(id)).toMatchObject({
      outcome: 'failed',
      failure_code: 'db_unavailable',
      delete_failure_code: 'bunny_unreachable',
    });
    expect(entries.filter((e) => e['event'] === 'retry_limit')).toMatchObject([
      { severity: 'ERROR', retry: { id: video, tries: 3 } },
    ]);
  });

  /** The read after a saved decision fails: what should be at Bunny isn't known. */
  const failStoryRead = () => {
    restoreReads = failQueries(
      app.get<Surreal>(SURREAL),
      'LET $f = IF $s.mediaFile != NONE',
    );
  };

  it.each([
    ['Hide', 'hide', { reason: NOTE }, 'hidden'],
    ['Send back', 'request-changes', { feedbackToSubmitter: NOTE }, 'editing'],
  ])(
    '%s deletes the captions when the story can’t be read after it, reported as a failure with one ERROR line (REQ-TRN-022, REQ-TRN-023)',
    async (_name, what, body, status) => {
      const { id, video } = await sentVideo();
      await decide(id, 'approve');
      if (what === 'request-changes') {
        // Sent back from hidden, with a copy a failed delete left.
        await decide(id, 'hide', { reason: NOTE });
        captions.has.set(video, new Map([['en', CAPTIONS.vtt]]));
      }
      expect(captions.on(video)).toEqual(['en']);
      entries.length = 0;
      failStoryRead();
      expect((await decide(id, what, body)).status).toBe(200);
      expect(await statusOf(migrator, id)).toBe(status);
      expect(captions.on(video)).toEqual([]);
      expect(captionsEvent(id)).toMatchObject({
        video_id: video,
        want: 'unpublished',
        deleted: ['en'],
        outcome: 'failed',
        failure_code: 'db_unavailable',
      });
      expect(captionsEvent(id)).not.toHaveProperty('delete_failure_code');
      expect(entries.filter((e) => e['event'] === 'retry_limit')).toMatchObject(
        [
          {
            severity: 'ERROR',
            retry: { what: 'captions_at_bunny', id: video },
          },
        ],
      );
    },
  );

  it('Hide stands when the story can’t be read and the delete fails too: both failures are reported (REQ-TRN-023)', async () => {
    const { id, video } = await sentVideo();
    await decide(id, 'approve');
    entries.length = 0;
    failStoryRead();
    captions.down = true;
    expect((await decide(id, 'hide', { reason: NOTE })).status).toBe(200);
    expect(await statusOf(migrator, id)).toBe('hidden');
    expect(captionsEvent(id)).toMatchObject({
      outcome: 'failed',
      failure_code: 'db_unavailable',
      delete_failure_code: 'bunny_unreachable',
    });
    expect(entries.filter((e) => e['event'] === 'retry_limit')).toMatchObject([
      { severity: 'ERROR', retry: { id: video, tries: 3 } },
    ]);
  });

  it.each(['approve', 'show'])(
    'a story that can’t be read after %s keeps what is at Bunny, reported as a failure (REQ-TRN-022, REQ-TRN-023)',
    async (what) => {
      const { id, video } = await sentVideo();
      if (what === 'show') {
        await decide(id, 'approve');
        await decide(id, 'hide', { reason: NOTE });
      }
      captions.has.set(video, new Map([['en', CAPTIONS.vtt]]));
      entries.length = 0;
      failStoryRead();
      expect((await decide(id, what)).status).toBe(200);
      expect(await statusOf(migrator, id)).toBe('approved');
      expect(captions.on(video)).toEqual(['en']);
      expect(captionsEvent(id)).toMatchObject({
        deleted: [],
        outcome: 'failed',
        failure_code: 'db_unavailable',
      });
    },
  );

  it('an Edit that replaces the video while Approve is uploading leaves nothing on either video (REQ-TRN-022)', async () => {
    const { id, video } = await sentVideo();
    const replacement = randomUUID();
    // The owner presses Edit (it finds nothing to delete yet) and uploads a new video, before
    // Approve's upload lands on the original.
    captions.whileUploading = async () => {
      await edit(ann, id);
      await run(
        migrator,
        `CREATE type::record('storyFile', $replacement) CONTENT {
           story: type::record('story', $id), person: user:ann, format: 'video',
           contentType: 'video/mp4', sizeBytes: 1000, storyVersion: 2, at: time::now() };
         UPDATE type::record('story', $id)
           SET mediaFile = type::record('storyFile', $replacement);`,
        { id, replacement },
      );
    };
    expect((await decide(id, 'approve')).status).toBe(200);
    expect(await statusOf(migrator, id)).toBe('editing');
    expect(captions.uploads.at(-1)).toMatchObject({ video, lang: 'en' });
    expect(captions.on(video)).toEqual([]);
    expect(captions.on(replacement)).toEqual([]);
  });

  it('Send back from hidden deletes any copy a failed delete left at Bunny (REQ-TRN-022)', async () => {
    const { id, video } = await sentVideo();
    await decide(id, 'approve');
    captions.down = true;
    await decide(id, 'hide', { reason: NOTE });
    captions.down = false;
    expect(captions.on(video)).toEqual(['en']);
    expect(
      (await decide(id, 'request-changes', { feedbackToSubmitter: NOTE }))
        .status,
    ).toBe(200);
    expect(await statusOf(migrator, id)).toBe('editing');
    expect(captions.on(video)).toEqual([]);
  });

  it('Show again puts them back; Reject from hidden takes them away again (REQ-TRN-022)', async () => {
    const { id, video } = await sentVideo();
    await decide(id, 'approve');
    await decide(id, 'hide', { reason: NOTE });
    expect(captions.on(video)).toEqual([]);
    expect((await decide(id, 'show')).status).toBe(200);
    expect(captions.on(video)).toEqual(['en']);
    await decide(id, 'hide', { reason: NOTE });
    // Bunny kept a copy somehow (a failed delete): Reject deletes it.
    captions.has.set(video, new Map([['en', CAPTIONS.vtt]]));
    expect(
      (await decide(id, 'reject', { feedbackToSubmitter: NOTE })).status,
    ).toBe(200);
    expect(await statusOf(migrator, id)).toBe('rejected');
    expect(captions.on(video)).toEqual([]);
  });

  it('a story approved before its transcript has nothing at Bunny yet (REQ-TRN-015, REQ-TRN-022)', async () => {
    const { id, video } = await sentVideo(false);
    expect((await decide(id, 'approve')).status).toBe(200);
    expect(captions.on(video)).toEqual([]);
  });

  it('Bunny failing never undoes the decision: one ERROR line for the nightly run (REQ-TRN-023)', async () => {
    const { id, video } = await sentVideo();
    captions.down = true;
    expect((await decide(id, 'approve')).status).toBe(200);
    expect(await statusOf(migrator, id)).toBe('approved');
    expect(entries.filter((e) => e['event'] === 'retry_limit')).toEqual([
      expect.objectContaining({
        severity: 'ERROR',
        retry: {
          what: 'captions_at_bunny',
          id: video,
          tries: 3,
          then: 'nightly_cleanup',
        },
      }),
    ]);
    expect(captionsEvent(id)).toMatchObject({
      outcome: 'failed',
      failure_code: 'bunny_unreachable',
    });
  });
});
