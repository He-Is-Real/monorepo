import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  type APIRequestContext,
  expect,
  type Locator,
  type Page,
  test,
} from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import {
  accountButton,
  openAccountMenu,
  countFetches,
  enlargeText,
  expectAllTargets,
  expectNoHorizontalOverflow,
  expectWholeWords,
  fetchesTakenIn,
  shots,
  withReference,
} from './helpers';
import {
  fixtureToken,
  STRIPE_E2E,
  STUB_USER_URL,
  WEB_SIGNED_IN_URL,
} from './servers';

// My submissions and My profile (M2 plan PR 8), on the signed-in server against the stub api-user
// (stub-api-user.mjs, checked against api-user.yaml in contract.e2e.ts). Each test is its own
// person, seeded in the stub. The real api-user and database behind these answers (what may be
// edited or deleted, and that a delete reaches every copy) is
// apps/api-user/integration/my-stories.int-spec.ts.

const PROFILE = `${WEB_SIGNED_IN_URL}/account`;
const SUBMISSIONS = `${WEB_SIGNED_IN_URL}/my-submissions`;
const FEEDBACK =
  'Thank you for sharing this. We felt it needs a little more about what changed for you.';
const TAKE_DOWN_REASON =
  'Someone named in your story asked us to check it with you first.';
const LONG =
  'When everything I had built came apart in a single winter and I could not find a reason to carry on Supercalifragilisticexpialidociously';

const SENT = '2026-10-20T12:00:00.000Z';
/** A story of each owner label, as the stub keeps them (Story states: five states, seven labels). */
const EVERY_STATUS = [
  // Never sent. Last changed 29 October 2026: kept 186 days (api-user's deletesAt; the
  // stub's 6 months).
  {
    id: 's_draft',
    status: 'editing',
    title: 'My draft',
    updatedAt: '2026-10-29T12:00:00.000Z',
  },
  {
    id: 's_pending',
    status: 'pending',
    title: 'Waiting one',
    submittedAt: SENT,
  },
  // Sent, then taken down to edit; last changed 1 November 2026: kept 186 days.
  {
    id: 's_editing',
    status: 'editing',
    title: 'Being edited one',
    submittedAt: SENT,
    updatedAt: '2026-11-01T12:00:00.000Z',
  },
  {
    id: 's_live',
    status: 'approved',
    title: 'Published one',
    slug: 'published-one',
    submittedAt: SENT,
  },
  {
    id: 's_changes',
    status: 'editing',
    title: 'Sent back one',
    submittedAt: SENT,
    rejectionFeedback: FEEDBACK,
    updatedAt: '2026-11-02T12:00:00.000Z',
  },
  {
    id: 's_hidden',
    status: 'hidden',
    title: 'Hidden one',
    submittedAt: SENT,
  },
  {
    id: 's_taken_down',
    status: 'hidden',
    title: 'Taken down one',
    submittedAt: SENT,
    takenDown: true,
    rejectionFeedback: TAKE_DOWN_REASON,
  },
  {
    id: 's_rejected',
    status: 'rejected',
    title: 'Not accepted one',
    submittedAt: SENT,
    rejectionFeedback: FEEDBACK,
    // Rejected 3 November 2026: deleted 90 days later.
    decidedAt: '2026-11-03T12:00:00.000Z',
  },
].map((s, i) => ({
  ...s,
  themeIds: ['healing'],
  // Newest first in the list: the stub lists in reverse order of seeding.
  createdAt: new Date(Date.UTC(2026, 9, 1 + i)).toISOString(),
}));

/** A new person for this test: their session in the stub, and in the page's storage. */
async function person(
  page: Page,
  request: APIRequestContext,
  seed: Record<string, unknown>,
  prefix = '',
) {
  const id = `${prefix}${randomUUID().replace(/-/g, '')}`;
  const res = await request.post(`${STUB_USER_URL}/__e2e/sessions/${id}`, {
    data: seed,
  });
  expect(res.status()).toBe(204);
  await page.addInitScript((session) => {
    window.localStorage.setItem('e2e-session', session);
  }, id);
  const auth = { authorization: `Bearer ${fixtureToken(id)}` };
  const read = async (path: string) =>
    (await request.get(`${STUB_USER_URL}${path}`, { headers: auth })).json();
  return {
    id,
    /** Changes a story as another tab does, at the version it has now. */
    editElsewhere: async (story: string, patch: object) => {
      const { version } = await read(`/v1/account/stories/${story}`);
      return (
        await request.patch(`${STUB_USER_URL}/v1/stories/${story}`, {
          headers: {
            ...auth,
            'content-type': 'application/merge-patch+json',
            'if-match': `"${version}"`,
          },
          data: patch,
        })
      ).status();
    },
    stories: async () =>
      (
        (await read('/v1/account/stories')).data as {
          id: string;
          status: string;
        }[]
      ).map((s) => [s.id, s.status]),
  };
}

const row = (page: Page, title: string): Locator =>
  page.locator('[data-submission]').filter({
    has: page.getByRole('heading', { name: title, exact: true }),
  });

test.describe('behaviour', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop',
    );
  });

  test('My profile shows nothing of “Your data” until it knows who is looking (REQ-ACC-009)', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const w = window as unknown as {
        e2eHoldSession?: Promise<void>;
        e2eRelease?: () => void;
      };
      w.e2eHoldSession = new Promise((done) => {
        w.e2eRelease = done;
      });
    });
    await page.goto('/account');
    const yourData = page.locator('section[aria-labelledby="your-data"]');
    await expect(yourData).toHaveCount(1);
    await expect(yourData).toBeHidden();
    await page.evaluate(() =>
      (window as unknown as { e2eRelease: () => void }).e2eRelease(),
    );
    await expect(
      page.getByRole('main').getByText(/to see your profile/),
    ).toBeVisible();
    await expect(yourData).toHaveCount(0);
  });

  test('from the account menu: every status, its feedback and what each one offers (REQ-PRO-044, REQ-PRO-046, REQ-PRO-001, REQ-PRO-002, REQ-PRO-004, REQ-PRO-005, REQ-PRO-006, REQ-MOD-058)', async ({
    page,
    request,
  }) => {
    await person(page, request, {
      testimony: 3,
      stories: EVERY_STATUS,
    });
    await page.goto(`${WEB_SIGNED_IN_URL}/about`);
    const menu = await openAccountMenu(page);
    // Both of the person's pages, each with an icon; on a phone the site's links follow them.
    const links = menu.getByRole('link').filter({ has: page.locator('svg') });
    await expect(links).toHaveText(['My submissions', 'My profile']);
    await expect(menu.getByRole('link').first()).toHaveText('My submissions');
    await page.getByRole('link', { name: 'My submissions' }).click();
    await expect(page).toHaveURL(SUBMISSIONS);
    await expect(
      page.getByRole('heading', { name: 'My submissions' }),
    ).toHaveCount(1);
    await expect(
      page.getByRole('heading', { level: 1, name: 'My submissions' }),
    ).toBeVisible();
    await expect(page.locator('[data-submission]')).toHaveCount(8);
    await expectWholeWords(page, 'My submissions');

    const offers = async (title: string) => {
      const r = row(page, title);
      return {
        status: await r.locator('[data-status]').innerText(),
        actions: await r
          .locator('a, button')
          .evaluateAll((els) => els.map((e) => e.textContent?.trim())),
      };
    };
    expect(await offers('My draft')).toEqual({
      status: 'Draft',
      actions: ['Continue', 'Preview', 'Delete'],
    });
    expect(await offers('Waiting one')).toEqual({
      status: 'Waiting for review',
      actions: ['Preview', 'Edit', 'Delete'],
    });
    expect(await offers('Being edited one')).toEqual({
      status: 'Being edited',
      actions: ['Continue editing', 'Preview', 'Delete'],
    });
    expect(await offers('Published one')).toEqual({
      status: 'Published',
      actions: ['View', 'Edit', 'Delete'],
    });
    expect(await offers('Sent back one')).toEqual({
      status: 'Sent back',
      actions: ['Continue editing', 'Preview', 'Delete'],
    });
    // A hidden story shows as it is.
    expect(await offers('Hidden one')).toEqual({
      status: 'Not on the site right now',
      actions: ['Preview', 'Edit', 'Delete'],
    });
    // One a moderator took down says so.
    expect(await offers('Taken down one')).toEqual({
      status: 'Taken down by our team',
      actions: ['Preview', 'Edit', 'Delete'],
    });
    // Rejected stories can only be deleted.
    expect(await offers('Not accepted one')).toEqual({
      status: 'Not accepted',
      actions: ['Preview', 'Delete'],
    });
    // The moderator's note, under "What our team said", while sent back or not accepted, and
    // why a moderator took it down.
    for (const title of ['Sent back one', 'Not accepted one']) {
      await expect(row(page, title).locator('[data-feedback]')).toContainText(
        `What our team said${FEEDBACK}`,
      );
    }
    await expect(
      row(page, 'Taken down one').locator('[data-feedback]'),
    ).toContainText(`What our team said${TAKE_DOWN_REASON}`);
    await expect(page.locator('[data-feedback]')).toHaveCount(3);
    // A draft or a story being edited says when it goes if nobody touches it, and a rejected
    // story when it goes; nothing waiting, published or hidden does.
    await expect(
      row(page, 'My draft').locator('[data-draft-expiry]'),
    ).toHaveText(
      'If you don’t change this draft, we’ll delete it after 3 May 2027.',
    );
    await expect(
      row(page, 'Being edited one').locator('[data-draft-expiry]'),
    ).toHaveText(
      'If you don’t change this story, we’ll delete it after 6 May 2027.',
    );
    await expect(
      row(page, 'Sent back one').locator('[data-draft-expiry]'),
    ).toHaveText(
      'If you don’t change this story, we’ll delete it after 7 May 2027.',
    );
    await expect(
      row(page, 'Not accepted one').locator('[data-draft-expiry]'),
    ).toHaveText(
      'We’ll delete this story after 1 February 2027. To keep our team’s note, download your data before then.',
    );
    await expect(page.locator('[data-draft-expiry]')).toHaveCount(4);
    await expect(
      row(page, 'Published one').getByRole('link', { name: 'View' }),
    ).toHaveAttribute('href', '/stories/published-one');
    await expect(
      row(page, 'My draft').getByRole('link', { name: 'Continue' }),
    ).toHaveAttribute('href', '/share?draft=s_draft');
    // Anything not on the site is previewed as others would see it (M3 plan PR 2).
    await expect(
      row(page, 'Waiting one').getByRole('link', { name: 'Preview' }),
    ).toHaveAttribute('href', '/account/stories/s_pending/preview');
  });

  test('My profile lists no stories, and leads to My submissions; an old link to the list there goes to it (REQ-PRO-045, REQ-PRO-047)', async ({
    page,
    request,
  }) => {
    await person(page, request, { testimony: 3, stories: EVERY_STATUS });
    let listed = 0;
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/v1/account/stories') listed++;
    });
    await page.goto(PROFILE);
    // Known to be signed in, so a list would be on its way.
    await expect(
      page.getByRole('button', { name: 'Download my data' }),
    ).toBeEnabled();
    await expect(page.getByRole('main').getByRole('heading')).toHaveText([
      'My profile',
      'Your account',
      'Stripe',
      'Your consent',
      'Testimony consent',
      'Sharing principles',
      'Terms of use',
      'Your data',
      'Download my data',
      'Delete my account',
      'Danger zone',
    ]);
    await expect(page.getByRole('main')).not.toContainText('Your stories');
    expect(listed).toBe(0);
    await page
      .getByRole('main')
      .getByRole('link', { name: 'My submissions' })
      .click();
    await expect(page).toHaveURL(SUBMISSIONS);
    await expect(page.locator('[data-submission]')).toHaveCount(8);

    await page.goto('about:blank');
    await page.goto(`${PROFILE}#my-submissions`);
    await expect(page).toHaveURL(SUBMISSIONS);
    await expect(page.locator('[data-submission]')).toHaveCount(8);
  });

  // Asked for as the server sends it: the browser fills in the person's stories afterwards.
  // Chromium with JavaScript turned off by Playwright still parses <noscript> as script-on.
  test('My submissions is never cached or indexed, and says it needs JavaScript (REQ-PRO-044)', async ({
    request,
  }) => {
    const res = await request.get(SUBMISSIONS);
    expect(res.status()).toBe(200);
    expect(res.headers()['cache-control']).toMatch(/no-store/);
    const html = await res.text();
    expect(html).toMatch(/<title>My submissions[^<]*<\/title>/);
    expect(html).toMatch(/<meta name="robots" content="noindex/);
    expect(html).toMatch(
      /<noscript>[^]*?Your submissions need JavaScript[^]*?<\/noscript>/,
    );
  });

  /** One story sent back with a file too long, and one with a file too big. */
  const overLimit = (more: Record<string, unknown> = {}) =>
    (
      [
        ['too_long', 'Long video', 'video'],
        ['too_big', 'Big recording', 'audio'],
      ] as const
    ).map(([unusableReason, title, primaryFormat]) => ({
      id: `s_${unusableReason}`,
      status: 'editing',
      title,
      primaryFormat,
      videoId: randomUUID(),
      uploaded: true,
      themeIds: ['healing'],
      submittedAt: SENT,
      mediaProblem: 'unusable',
      unusableFile: 'recording',
      unusableReason,
      ...more,
    }));

  test('a trusted submitter reads their own limits (REQ-PRO-041)', async ({
    page,
    request,
  }) => {
    await person(page, request, {
      testimony: 3,
      trusted: true,
      stories: overLimit(),
    });
    await page.goto(SUBMISSIONS);
    await expect(
      row(page, 'Long video').locator('[data-media-problem]'),
    ).toHaveText(
      'Your video is longer than we can take. Trim it to 180 minutes or less, then upload it again.',
    );
    await expect(
      row(page, 'Big recording').locator('[data-media-problem]'),
    ).toHaveText(
      'Your recording is bigger than we can take. Make it 2 GB or less, for example by exporting it as an MP3, then upload it again.',
    );
  });

  test('when the limits can’t be read, the list still shows, and says how to fix the file without them (REQ-PRO-039, REQ-PRO-040)', async ({
    page,
    request,
  }) => {
    await person(page, request, { testimony: 3, stories: overLimit() });
    await page.route('**/v1/account/limits', (route) =>
      route.fulfill({ status: 503, json: {} }),
    );
    await page.goto(SUBMISSIONS);
    await expect(
      row(page, 'Long video').locator('[data-media-problem]'),
    ).toHaveText(
      'Your video is longer than we can take. Trim it, then upload it again.',
    );
    await expect(
      row(page, 'Big recording').locator('[data-media-problem]'),
    ).toHaveText(
      'Your recording is bigger than we can take. Make it smaller, for example by exporting it as an MP3, then upload it again.',
    );
  });

  test('a story a moderator sent back shows their note and what is wrong with its file (REQ-PRO-042)', async ({
    page,
    request,
  }) => {
    await person(page, request, {
      testimony: 3,
      stories: overLimit({ rejectionFeedback: FEEDBACK }),
    });
    await page.goto(SUBMISSIONS);
    const story = row(page, 'Long video');
    await expect(story.locator('[data-feedback]')).toContainText(FEEDBACK);
    await expect(story.locator('[data-media-problem]')).toContainText(
      'Trim it to 15 minutes or less, then upload it again.',
    );
    await expect(
      story.getByRole('link', { name: 'Upload another file' }),
    ).toBeVisible();
    await expectWholeWords(page, 'a note and a file that can’t be used');
    await expectNoHorizontalOverflow(page);
  });

  // Part 1a (Joel, 2026-11-10): a file that couldn't be used, and a video being fixed.
  test('a story whose file couldn’t be used needs a new one; a video off the site is being fixed (REQ-PRO-003, REQ-PRO-004, REQ-PRO-007, REQ-PRO-008, REQ-PRO-012, REQ-PRO-039, REQ-PRO-040, REQ-PRO-043)', async ({
    page,
    request,
  }) => {
    const media = (id: string, format: 'video' | 'audio') => ({
      id,
      primaryFormat: format,
      videoId: randomUUID(),
      uploaded: true,
      themeIds: ['healing'],
      submittedAt: SENT,
    });
    await person(page, request, {
      testimony: 3,
      stories: [
        {
          ...media('s_video', 'video'),
          status: 'editing',
          title: 'Unusable video',
          mediaProblem: 'unusable',
          // Sent back for its file 1 November 2026: kept 186 days.
          updatedAt: '2026-11-01T12:00:00.000Z',
        },
        {
          ...media('s_audio', 'audio'),
          status: 'editing',
          title: 'Unusable recording',
          mediaProblem: 'unusable',
        },
        {
          ...media('s_picture', 'audio'),
          status: 'editing',
          title: 'Unusable picture',
          mediaProblem: 'unusable',
          unusableFile: 'picture',
        },
        {
          ...media('s_long_video', 'video'),
          status: 'editing',
          title: 'Long video',
          mediaProblem: 'unusable',
          unusableFile: 'recording',
          unusableReason: 'too_long',
        },
        {
          ...media('s_long_audio', 'audio'),
          status: 'editing',
          title: 'Long recording',
          mediaProblem: 'unusable',
          unusableFile: 'recording',
          unusableReason: 'too_long',
        },
        {
          ...media('s_big_video', 'video'),
          status: 'editing',
          title: 'Big video',
          mediaProblem: 'unusable',
          unusableFile: 'recording',
          unusableReason: 'too_big',
        },
        {
          ...media('s_big_audio', 'audio'),
          status: 'editing',
          title: 'Big recording',
          mediaProblem: 'unusable',
          unusableFile: 'recording',
          unusableReason: 'too_big',
        },
        {
          ...media('s_ready', 'video'),
          status: 'editing',
          title: 'New file in',
          unusableFile: 'recording',
          updatedAt: '2026-11-02T12:00:00.000Z',
        },
        {
          ...media('s_fixing', 'video'),
          status: 'hidden',
          title: 'Video being fixed',
          processing: 'processing',
        },
        {
          ...media('s_video_taken_down', 'video'),
          status: 'hidden',
          title: 'Video taken down',
          takenDown: true,
          rejectionFeedback: TAKE_DOWN_REASON,
        },
      ],
    });
    await page.goto(SUBMISSIONS);
    const video = row(page, 'Unusable video');
    await expect(video.locator('[data-status]')).toHaveText('Needs a new file');
    await expect(video.locator('[data-media-problem]')).toHaveText(
      'We couldn’t read your video file. Please try uploading it again. If that doesn’t work, export it as an MP4 and upload that.',
    );
    await expect(
      video.getByRole('link', { name: 'Upload another file' }),
    ).toHaveAttribute('href', '/share?draft=s_video');
    // Still being edited, so it says when it goes if nobody touches it.
    await expect(video.locator('[data-draft-expiry]')).toHaveText(
      'If you don’t change this story, we’ll delete it after 6 May 2027.',
    );
    await expect(
      row(page, 'Unusable recording').locator('[data-media-problem]'),
    ).toHaveText(
      'We couldn’t read your recording file. Please try uploading it again. If that doesn’t work, export it as an MP3 and upload that.',
    );
    // Longer or bigger than the limit, found once it was sent (TL1, RM1).
    for (const [title, words] of [
      [
        'Long video',
        'Your video is longer than we can take. Trim it to 15 minutes or less, then upload it again.',
      ],
      [
        'Long recording',
        'Your recording is longer than we can take. Trim it to 15 minutes or less, then upload it again.',
      ],
      [
        'Big video',
        'Your video is bigger than we can take. Make it 4 GB or less, for example by exporting it at 1080p, then upload it again.',
      ],
      [
        'Big recording',
        'Your recording is bigger than we can take. Make it 500 MB or less, for example by exporting it as an MP3, then upload it again.',
      ],
    ]) {
      const long = row(page, title);
      await expect(long.locator('[data-status]')).toHaveText(
        'Needs a new file',
      );
      await expect(long.locator('[data-media-problem]')).toHaveText(words);
      await expect(
        long.getByRole('link', { name: 'Upload another file' }),
      ).toBeVisible();
      // It was sent back by the site, so nothing speaks of a moderator or a review (REQ-PRO-043).
      await expect(long).not.toContainText(/\b(moderator|review|our team)/i);
    }
    await expectWholeWords(page, 'files that couldn’t be used');
    await expectNoHorizontalOverflow(page);
    // An audio story's picture video failed: the recording is asked for
    // again, and a picture if they like.
    const picture = row(page, 'Unusable picture');
    await expect(picture.locator('[data-status]')).toHaveText(
      'Needs a new file',
    );
    await expect(picture.locator('[data-media-problem]')).toHaveText(
      'We couldn’t use your picture. Please upload your recording again, and a picture if you like.',
    );
    await expect(
      picture.getByRole('link', { name: 'Upload your recording again' }),
    ).toHaveAttribute('href', '/share?draft=s_picture');
    // Sent back for its file, and the new one is in.
    const ready = row(page, 'New file in');
    await expect(ready.locator('[data-status]')).toHaveText(
      'Ready to send again',
    );
    await expect(ready.locator('[data-media-problem]')).toHaveText(
      'Thanks, your new file is in. Send it when you’re ready.',
    );
    await expect(
      ready.getByRole('link', { name: 'Send again' }),
    ).toHaveAttribute('href', '/share?draft=s_ready');
    await expect(ready.locator('[data-draft-expiry]')).toHaveText(
      'If you don’t change this story, we’ll delete it after 7 May 2027.',
    );
    const fixing = row(page, 'Video being fixed');
    await expect(fixing.locator('[data-status]')).toHaveText(
      'Not on the site right now',
    );
    await expect(fixing).toContainText(
      'We’re fixing your video. It will be back by itself.',
    );
    await expect(fixing.locator('a, button')).toHaveText([
      'Preview',
      'Edit',
      'Delete',
    ]);
    // Codex r1 F6: a video a moderator took down won't come back by itself; it shows the reason
    // instead.
    const takenDown = row(page, 'Video taken down');
    await expect(takenDown.locator('[data-status]')).toHaveText(
      'Taken down by our team',
    );
    await expect(takenDown).toContainText(TAKE_DOWN_REASON);
    await expect(takenDown).not.toContainText('back by itself');
  });

  test('download my data: a file of everything of mine, and nobody else’s (REQ-PRO-028)', async ({
    page,
    request,
  }) => {
    await person(page, request, {
      testimony: 3,
      stories: [
        {
          id: 'm1',
          status: 'approved',
          title: 'Only mine',
          slug: 'only-mine',
          socialMediaSharingConsent: {
            version: 1,
            agreedAt: '2026-10-31T12:00:00.000Z',
          },
        },
        { id: 'm2', title: 'My draft' },
      ],
    });
    // Someone else in the stub, with a story of their own.
    const other = randomUUID().replace(/-/g, '');
    expect(
      (
        await request.post(`${STUB_USER_URL}/__e2e/sessions/${other}`, {
          data: {
            stories: [{ id: 'o1', title: 'Someone else’s story' }],
          },
        })
      ).status(),
    ).toBe(204);
    await page.goto(SUBMISSIONS);
    // Plan 4e: a story's sharing consent is shown, read only (it can't be withdrawn).
    await expect(
      row(page, 'Only mine').locator('[data-shared-on-social]'),
    ).toHaveText(
      'You allowed us to share it on social media (on 31 Oct 2026).',
    );
    await expect(page.locator('[data-shared-on-social]')).toHaveCount(1);
    // A draft was never asked.
    await expect(page.locator('[data-not-shared-on-social]')).toHaveCount(0);
    await page.goto(PROFILE);
    const card = page.locator('[data-download-data]');
    await expect(card).toContainText(
      'Get a copy of your data in one file (JSON) that explains each part',
    );
    await expect(card).not.toContainText('everything we hold');
    const saving = page.waitForEvent('download');
    await card.getByRole('button', { name: 'Download my data' }).click();
    const download = await saving;
    expect(download.suggestedFilename()).toMatch(
      /^he-is-real-my-data-\d{4}-\d{2}-\d{2}\.json$/,
    );
    const text = await readFile(await download.path(), 'utf8');
    const file = JSON.parse(text) as {
      about: { sections: Record<string, string> };
      stories: {
        title: string;
        status: string;
        socialMediaSharingConsent: { version: number } | null;
      }[];
      agreements: {
        termsOfUse: { version: number } | null;
        testimonyConsent: { version: number } | null;
        sharingPrinciples: { version: number } | null;
      };
    };
    // Plan 4e: each story's own sharing consent, and the versions the person agreed to.
    expect(
      file.stories.map((s) => [
        s.title,
        s.status,
        s.socialMediaSharingConsent?.version ?? null,
      ]),
    ).toEqual([
      ['My draft', 'editing', null],
      ['Only mine', 'approved', 1],
    ]);
    expect(file.agreements).toMatchObject({
      termsOfUse: { version: 2 },
      testimonyConsent: { version: 3 },
      sharingPrinciples: { version: 1 },
    });
    expect(Object.keys(file.about.sections).length).toBeGreaterThan(0);
    expect(text).not.toContain('Someone else');
    // Laid out to be read, not one long line.
    expect(text.split('\n').length).toBeGreaterThan(20);
    await expect(card.getByRole('status')).toHaveText(
      /^Your file he-is-real-my-data-.+\.json is saved to your downloads\. Its links to your videos and pictures work for 7 days\.$/,
    );
  });

  test('download my data when it can’t be prepared: it says so, and trying again is possible', async ({
    page,
    request,
  }) => {
    await person(page, request, {}, 'export-fails');
    await page.goto(PROFILE);
    const card = page.locator('[data-download-data]');
    let downloads = 0;
    page.on('download', () => (downloads += 1));
    await card.getByRole('button', { name: 'Download my data' }).click();
    await expect(card.getByRole('alert')).toHaveText(
      withReference('Something went wrong. Please try again later.'),
    );
    await expect(
      card.getByRole('button', { name: 'Download my data' }),
    ).toBeEnabled();
    expect(downloads).toBe(0);
  });

  test('Edit a published story: it asks first, takes it down and opens it to edit (REQ-PRO-014)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, {
      testimony: 3,
      stories: [
        {
          id: 'p1',
          status: 'approved',
          title: 'Live one',
          slug: 'live-one',
          submittedAt: SENT,
        },
      ],
    });
    await page.goto(SUBMISSIONS);
    const story = row(page, 'Live one');
    await story.getByRole('button', { name: 'Edit' }).click();
    await expect(story.locator('[data-confirm]')).toContainText(
      'It comes off the site straight away',
    );
    // "Cancel" (an edit's way out) leaves it on the site.
    await story.getByRole('button', { name: 'Cancel' }).click();
    expect(await me.stories()).toEqual([['p1', 'approved']]);
    await story.getByRole('button', { name: 'Edit' }).click();
    await story.getByRole('button', { name: 'Edit story' }).click();
    await expect(page).toHaveURL(/\/share\?draft=p1$/);
    expect(await me.stories()).toEqual([['p1', 'editing']]);
    // Back on My submissions, it is being edited: continue it, or delete it.
    await page.goto(SUBMISSIONS);
    await expect(row(page, 'Live one').locator('[data-status]')).toHaveText(
      'Being edited',
    );
  });

  test('Edit a story waiting for review: it opens to edit at once (REQ-PRO-014)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, {
      testimony: 3,
      stories: [
        {
          id: 'w1',
          status: 'pending',
          title: 'Waiting one',
          submittedAt: SENT,
        },
      ],
    });
    await page.goto(SUBMISSIONS);
    await row(page, 'Waiting one')
      .getByRole('button', { name: 'Edit' })
      .click();
    await expect(page).toHaveURL(/\/share\?draft=w1$/);
    expect(await me.stories()).toEqual([['w1', 'editing']]);
  });

  test('delete a published story, after “This can’t be undone” (REQ-PRO-021)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, {
      stories: [
        {
          id: 'l1',
          status: 'approved',
          title: 'Live one',
          slug: 'live-one',
          submittedAt: SENT,
        },
      ],
    });
    await page.goto(SUBMISSIONS);
    const story = row(page, 'Live one');
    await story.getByRole('button', { name: 'Delete' }).click();
    const step = story.getByRole('alertdialog');
    await expect(step).toHaveAccessibleName('Delete this story for good?');
    await expect(step).toHaveAccessibleDescription(
      'Its text and any video or audio go too, and it comes off the site. This can’t be undone.',
    );
    await story.getByRole('button', { name: 'Delete story' }).click();
    await expect(page.locator('[data-notice]')).toContainText(
      '“Live one” is deleted.',
    );
    await expect(page.locator('[data-submission]')).toHaveCount(0);
    expect(await me.stories()).toEqual([]);
  });

  test('delete a draft, after saying so; “Keep it” keeps it (REQ-PRO-021, REQ-LOOK-040)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, {
      stories: [
        { id: 'd1', title: 'Keep me' },
        { id: 'd2', title: 'Delete me' },
      ],
    });
    await page.goto(SUBMISSIONS);
    const keep = row(page, 'Keep me');
    await keep.getByRole('button', { name: 'Delete' }).click();
    await keep.getByRole('button', { name: 'Keep it' }).click();
    await expect(keep.getByRole('button', { name: 'Delete' })).toBeVisible();

    const gone = row(page, 'Delete me');
    await gone.getByRole('button', { name: 'Delete' }).click();
    await expect(gone.locator('[data-confirm]')).toContainText(
      'This can’t be undone.',
    );
    await gone.getByRole('button', { name: 'Delete draft' }).click();
    await expect(page.locator('[data-notice]')).toContainText(
      '“Delete me” is deleted.',
    );
    await expect(page.locator('[data-submission]')).toHaveCount(1);
    await expect(
      page.getByRole('heading', { name: 'My submissions' }),
    ).toBeFocused();
    expect(await me.stories()).toEqual([['d1', 'editing']]);
  });

  test('the “Are you sure?” step takes keyboard focus to its question, never the Delete button, and Escape means no (REQ-LOOK-041)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, {
      stories: [{ id: 'k1', title: 'Keep me' }],
    });
    await page.goto(SUBMISSIONS);
    const story = row(page, 'Keep me');
    // In the Danger zone, opened from the keyboard.
    await story.getByRole('button', { name: 'Delete' }).focus();
    await page.keyboard.press('Enter');
    const step = story.getByRole('alertdialog', {
      name: 'Delete this draft for good?',
    });
    await expect(step.getByText('Delete this draft for good?')).toBeFocused();
    await expect(
      step.getByRole('button', { name: 'Delete draft' }),
    ).not.toBeFocused();
    // Enter again lands on the question, so nothing is deleted.
    await page.keyboard.press('Enter');
    await expect(step).toBeVisible();
    expect(await me.stories()).toEqual([['k1', 'editing']]);
    // Escape is "no": the step goes and focus is back on Delete.
    await page.keyboard.press('Escape');
    await expect(step).toHaveCount(0);
    await expect(story.getByRole('button', { name: 'Delete' })).toBeFocused();
    expect(await me.stories()).toEqual([['k1', 'editing']]);
  });

  test('once the person signs out, what they did is never shown: not a notice, not one finishing late', async ({
    page,
    request,
  }) => {
    await countFetches(page);
    const me = await person(page, request, {
      stories: [
        { id: 'o1', title: 'Gone first' },
        { id: 'o2', title: 'Gone later' },
      ],
    });
    await page.goto(SUBMISSIONS);
    const first = row(page, 'Gone first');
    await first.getByRole('button', { name: 'Delete' }).click();
    await first.getByRole('button', { name: 'Delete draft' }).click();
    await expect(page.locator('[data-notice]')).toContainText(
      '“Gone first” is deleted.',
    );

    // The next delete is held on its way while the person signs out (here, or in another tab).
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    await page.route(`${STUB_USER_URL}/v1/stories/o2`, async (route) => {
      await held;
      await route.continue();
    });
    const later = row(page, 'Gone later');
    await later.getByRole('button', { name: 'Delete' }).click();
    const answered = page.waitForResponse(`${STUB_USER_URL}/v1/stories/o2`);
    await later.getByRole('button', { name: 'Delete draft' }).click();
    await accountButton(page).click();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(
      page.getByRole('link', { name: 'Sign in' }).first(),
    ).toBeVisible();
    await expect(page.locator('[data-notice]')).toBeEmpty();

    release();
    await (await answered).finished();
    // Let the page take the answer in before looking.
    await fetchesTakenIn(page);
    expect(await me.stories()).toEqual([]);
    await expect(page.locator('[data-notice]')).toBeEmpty();
    await expect(page.getByText(/Gone (first|later)/)).toHaveCount(0);
  });

  test('a story that changed elsewhere isn’t deleted: the list catches up and says so', async ({
    page,
    request,
  }) => {
    // Agreed to the testimony consent, so the other tab may edit the story.
    const me = await person(page, request, {
      testimony: 3,
      stories: [{ id: 'c1', title: 'Busy one' }],
    });
    await page.goto(SUBMISSIONS);
    const story = row(page, 'Busy one');
    await story.getByRole('button', { name: 'Delete' }).click();
    // Another tab edits it meanwhile, so the stub refuses the page's version (412).
    expect(await me.editElsewhere('c1', { body: 'From the other tab' })).toBe(
      200,
    );
    await story.getByRole('button', { name: 'Delete draft' }).click();
    await expect(story.getByRole('alert')).toContainText(
      'This story changed since the page loaded.',
    );
    expect(await me.stories()).toEqual([['c1', 'editing']]);
  });

  test('Your consent says which version of each text the person agreed to and when, with that version to read (REQ-PRO-048, REQ-CON-045)', async ({
    page,
    request,
  }) => {
    // An older version than the latest (3): what they agreed to, not what is in force.
    await person(page, request, { testimony: 1 });
    await page.goto(PROFILE);
    const consent = page.getByRole('region', { name: 'Your consent' });
    const testimony = consent.locator('[data-agreed="testimony-consent"]');
    await expect(testimony).toContainText(
      /You agreed to version 1 on \d{1,2} \w+ \d{4}\./,
    );
    await expect(consent.locator('[data-agreed="terms-of-use"]')).toContainText(
      /You agreed to version 2 on \d{1,2} \w+ \d{4}\./,
    );
    await expect(
      consent.getByRole('link', { name: 'Read version 2 of the terms of use' }),
    ).toHaveAttribute('href', '/terms/versions/2');
    // By role: the page before stays in the document, hidden, after a client-side navigation.
    const text = page.getByRole('article', { name: 'Testimony consent' });
    await testimony
      .getByRole('link', { name: 'Read version 1 of the testimony consent' })
      .click();
    await expect(page).toHaveURL(/\/testimony-consent\/versions\/1$/);
    await expect(text).toHaveAttribute('data-legal-version', '1');
    await expect(page.getByRole('note')).toContainText(
      'This is an earlier version',
    );
    await page
      .getByRole('link', { name: /^Read the latest testimony consent/ })
      .click();
    await expect(page).toHaveURL(/\/testimony-consent$/);
    await expect(text).toHaveAttribute('data-legal-version', '3');
  });

  test('My submissions opens the sharing consent a story was sent with, says when there is none, and tries again when the words can’t be read (REQ-PRO-049)', async ({
    page,
    request,
  }) => {
    const sent = {
      status: 'approved',
      submittedAt: '2026-10-31T12:00:00.000Z',
    };
    await person(page, request, {
      testimony: 3,
      stories: [
        {
          id: 's1',
          title: 'Shared widely',
          slug: 'shared-widely',
          ...sent,
          socialMediaSharingConsent: {
            version: 0,
            agreedAt: '2026-10-31T12:00:00.000Z',
          },
        },
        { id: 's2', title: 'Only here', slug: 'only-here', ...sent },
      ],
    });
    let fail = true;
    await page.route('**/legal-text?*', (route) => {
      if (!fail) return route.continue();
      fail = false;
      return route.fulfill({ status: 503 });
    });
    await page.goto(SUBMISSIONS);
    await expect(row(page, 'Only here')).toContainText(
      'You haven’t allowed us to share it on social media.',
    );
    const shared = row(page, 'Shared widely');
    await expect(shared).not.toContainText('You haven’t allowed us');
    await shared.getByText('Read what you agreed to (version 0)').click();
    await shared.getByRole('button', { name: 'Try again' }).click();
    // Version 0, not the latest: only version 1 names WhatsApp.
    const text = shared.getByRole('region', {
      name: 'The social media sharing consent, version 0',
    });
    await expect(text).toContainText('YouTube, Instagram, TikTok and Facebook');
    await expect(text).not.toContainText('WhatsApp');
  });

  test('Your consent says which version of the sharing principles the person agreed to, and opens its words there (REQ-PRO-048, REQ-CON-061)', async ({
    page,
    request,
  }) => {
    await person(page, request, { testimony: 3, principles: 0 });
    await page.goto(PROFILE);
    const principles = page.locator('[data-agreed="sharing-principles"]');
    await expect(principles).toContainText(
      /You agreed to version 0 on \d{1,2} \w+ \d{4}\./,
    );
    // No page shows them, so their words open here: version 0's, not the latest's.
    await expect(principles.getByRole('link')).toHaveCount(0);
    await principles
      .getByText('Read version 0 of the sharing principles')
      .click();
    await expect(principles).toContainText('Biblical Integrity');
    await expect(principles).not.toContainText('others, in love,');
  });

  test('Your consent, before a first story: the testimony consent and the sharing principles aren’t agreed to yet (REQ-PRO-048)', async ({
    page,
    request,
  }) => {
    await person(page, request, {});
    await page.goto(PROFILE);
    for (const [document, words] of [
      [
        'testimony-consent',
        'You haven’t agreed to this yet. We’ll ask you before your first story.',
      ],
      [
        'sharing-principles',
        'You haven’t agreed to these yet. We’ll ask you when you next share a story.',
      ],
    ]) {
      const text = page.locator(`[data-agreed="${document}"]`);
      await expect(text).toContainText(words);
      await expect(text.getByRole('link')).toHaveCount(0);
    }
  });

  test('the one account-wide withdrawal is Delete my account; each story is taken down on its own (REQ-DON-011, REQ-PRO-024, REQ-CON-022)', async ({
    page,
    request,
  }) => {
    await person(page, request, {
      testimony: 3,
      stories: [
        { id: 't1', status: 'approved', title: 'Live one', slug: 'live-one' },
      ],
    });
    await page.goto(SUBMISSIONS);
    await expect(
      row(page, 'Live one').getByRole('button', { name: 'Edit' }),
    ).toBeVisible();
    await page.goto(PROFILE);
    await expect(
      page.locator('[data-delete-account]').getByRole('button'),
    ).toBeVisible();
    // Plan 4e (8b P4): deleting the account is the withdrawal; no "take all my stories off the
    // site", and no account-wide sharing.
    await expect(
      page.getByRole('button', { name: /take all my stories off/i }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('heading', { name: 'Privacy and consent' }),
    ).toHaveCount(0);
    const card = page.locator('[data-delete-account]');
    await expect(card).toContainText(
      'This withdraws your consent and deletes your stories',
    );
    await card.getByRole('button', { name: 'Delete my account' }).click();
    await expect(card).toContainText('It withdraws your consent');
    // Nothing kept afterwards suggests consent: no "record of your consents" is promised.
    await expect(card).not.toContainText('record of the consents');
    // A monthly gift is changed or stopped on Stripe's portal, linked here as on /donate, under
    // its own heading.
    await expect(
      page
        .getByRole('region', { name: 'Stripe', exact: true })
        .getByRole('link', { name: 'Manage monthly gift' }),
    ).toHaveAttribute('href', STRIPE_E2E.donorPortalUrl);
  });

  test('delete my account, by keyboard: it asks for the word, then the account is gone (REQ-PRO-024)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, {
      testimony: 3,
      stories: [{ id: 'x1', status: 'approved', title: 'Mine', slug: 'mine' }],
    });
    await page.goto(PROFILE);
    // Loaded (and so hydrated) before the keyboard starts.
    await expect(
      page.getByRole('button', { name: 'Download my data' }),
    ).toBeEnabled();
    const card = page.locator('[data-delete-account]');
    await card.getByRole('button', { name: 'Delete my account' }).focus();
    await page.keyboard.press('Enter');
    const word = card.getByLabel('Type delete to confirm');
    await expect(word).toBeFocused();
    const go = card.getByRole('button', { name: 'Delete my account for good' });
    await page.keyboard.type('delet');
    await expect(go).toBeDisabled();
    await page.keyboard.press('Enter');
    await expect(card.locator('[data-deleted]')).toHaveCount(0);
    // Keep my account closes it and forgets the word.
    await card.getByRole('button', { name: 'Keep my account' }).click();
    await card.getByRole('button', { name: 'Delete my account' }).click();
    await expect(word).toHaveValue('');
    await page.keyboard.type('Delete');
    await expect(go).toBeEnabled();
    await page.keyboard.press('Enter');
    // Signed out (here, the fixtures go home in Clerk's place) and the token works no more.
    await expect(page).toHaveURL(`${WEB_SIGNED_IN_URL}/`);
    const gone = await request.get(`${STUB_USER_URL}/v1/account`, {
      headers: { authorization: `Bearer ${fixtureToken(me.id)}` },
    });
    expect(gone.status()).toBe(401);
  });

  test('delete my account when the server fails after deleting it: it checks, finds it gone, and signs out', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, {
      testimony: 3,
      eraseThenFail: true,
    });
    await page.goto(PROFILE);
    await expect(
      page.getByRole('button', { name: 'Download my data' }),
    ).toBeEnabled();
    const card = page.locator('[data-delete-account]');
    await card.getByRole('button', { name: 'Delete my account' }).click();
    await card.getByLabel('Type delete to confirm').fill('delete');
    await card
      .getByRole('button', { name: 'Delete my account for good' })
      .click();
    await expect(page).toHaveURL(`${WEB_SIGNED_IN_URL}/`);
    const gone = await request.get(`${STUB_USER_URL}/v1/account`, {
      headers: { authorization: `Bearer ${fixtureToken(me.id)}` },
    });
    expect(gone.status()).toBe(401);
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} scheme`, () => {
    test.use({ colorScheme: scheme });

    test('My submissions and My profile fit the screen with long titles and feedback, with 44 px targets', async ({
      page,
      request,
    }, info) => {
      await person(page, request, {
        testimony: 3,
        stories: EVERY_STATUS.map((s) => ({
          ...s,
          ...(s.status === 'approved'
            ? {
                socialMediaSharingConsent: {
                  version: 1,
                  agreedAt: '2026-10-31T12:00:00.000Z',
                },
              }
            : {}),
          title: `${s.title}: ${LONG}`,
          ...(s.rejectionFeedback
            ? { rejectionFeedback: `${FEEDBACK} ${LONG}` }
            : {}),
        })),
      });
      await page.goto(SUBMISSIONS);
      await expect(page.locator('[data-submission]')).toHaveCount(8);
      await expect(page.locator('[data-shared-on-social]')).toBeVisible();
      // Open one confirmation too: it's part of the page someone sees.
      await page
        .locator('[data-submission="draft"]')
        .getByRole('button', { name: 'Delete' })
        .click();
      await expectNoHorizontalOverflow(page);
      await expectAllTargets(page);
      await shots(page, info.project.name, scheme, 'my-submissions', {
        signedIn: true,
      });

      await page.goto(PROFILE);
      await page
        .locator('[data-delete-account]')
        .getByRole('button', { name: 'Delete my account' })
        .click();
      await expectNoHorizontalOverflow(page);
      await expectAllTargets(page);
      await shots(page, info.project.name, scheme, 'profile', {
        signedIn: true,
      });
    });
  });
}

// Signed out, My submissions, My profile and an own story's preview each ask people to sign in; that link
// starts a short line but is still a 44 px target (Codex, PR 273).
test('signed out: My submissions, My profile and a preview ask to sign in and come back, with 44 px targets (REQ-PRO-044)', async ({
  page,
}) => {
  for (const [path, words] of [
    ['/my-submissions', /to see the stories you’ve shared/],
    ['/account', /to see your profile/],
    ['/account/stories/v1/preview', /to see your story’s preview/],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('main').getByText(words)).toBeVisible();
    await expect(
      page.getByRole('main').getByRole('link', { name: 'Sign in' }),
    ).toHaveAttribute(
      'href',
      `/sign-in?redirect_url=${encodeURIComponent(path)}`,
    );
    await expectNoHorizontalOverflow(page);
    await expectAllTargets(page);
  }
});

test('200% text on the smallest phone: My submissions and My profile still fit', async ({
  page,
  request,
}, info) => {
  test.skip(info.project.name !== 'phone-320', 'the smallest phone');
  await enlargeText(page);
  await person(page, request, {
    stories: EVERY_STATUS.map((s) => ({
      ...s,
      title: `${s.title}: ${LONG}`,
    })),
  });
  await page.goto(SUBMISSIONS);
  await expect(page.locator('[data-submission]')).toHaveCount(8);
  await expectNoHorizontalOverflow(page);
  await page.goto(PROFILE);
  await expect(page.locator('[data-delete-account]')).toBeVisible();
  await expectNoHorizontalOverflow(page);
});
