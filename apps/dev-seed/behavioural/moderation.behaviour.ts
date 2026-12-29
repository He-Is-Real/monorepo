import { expect, type Page, test } from '@heisreal/policy-watch';
import BUNNY_MEDIA from '../src/app/bunny-media.json';
import { CAPTIONS_STORY, DATASET, PICTURE_STORY } from '../src/app/dataset';
import { captionFile, printTimes, secondsUntil } from './caption-file';
import { approve, takeDown } from './moderate';
import { API_URL } from './playwright.config';
import { signInAsStaff } from './staff-session';

// Staff on dev after every deploy (DVT1, DVT2): a Moderator publishes a dummy video story and takes
// it down in the real pages, against the real Bunny, and an Admin gets in where a Moderator doesn't.
// The reset before each run makes the story wait for review again. It runs after every other
// test (playwright.config.ts): while the story is published it would be in their lists.

/** Bunny answers within seconds, in its storage and to a viewer: its CDN caches no captions (TC17). */
const LIMIT_MS = 30_000;

/**
 * Only after a failure, an approval's unclear one too: takes the story off the site again. The
 * test's own failure stays the one reported.
 */
async function cleanUp(page: Page, storyId: string) {
  await takeDown(page, storyId).catch(() =>
    console.log(`${storyId} may still be published`),
  );
}

test.describe('as the Moderator', () => {
  // One after the other: both sign in as the same Clerk user. Time for a step that runs to its
  // limit and then for taking the story down.
  test.describe.configure({ mode: 'default', timeout: 5 * 60_000 });

  test('a Moderator publishes a story and takes it down: its captions are at Bunny only in between (REQ-TRN-022, REQ-MOD-066, REQ-MOD-057)', async ({
    page,
    request,
  }) => {
    const clip = DATASET.stories.find((s) => s.id === CAPTIONS_STORY)?.media
      ?.clip as keyof typeof BUNNY_MEDIA.clips;
    // The library's CDN host, from a published story's links.
    const shown = DATASET.stories.find(
      (s) => s.status === 'approved' && s.format === 'video',
    );
    const story = await request.get(`${API_URL}/v1/stories/${shown?.slug}`);
    const { host } = new URL((await story.json()).media[0].thumbnailUrl);
    const captions = captionFile(host, BUNNY_MEDIA.clips[clip].videoId);

    await signInAsStaff(page, 'Moderator');
    // Soft: were captions left there by a run that was cut off, this one fails but takes them away.
    expect
      .soft(await captions.stored(), 'the caption file before approval')
      .toBe(404);

    let maybePublished = true;
    try {
      const approved = await approve(page, CAPTIONS_STORY);
      const up = await secondsUntil(approved, LIMIT_MS, {
        stored: async () => (await captions.stored()) === 200,
        'readable as a viewer fetches them': async () =>
          (await captions.viewer()) === 200,
      });
      printTimes('Approve', up, LIMIT_MS);
      expect(up.stored, 'captions at Bunny after Approve').not.toBeNull();
      expect(
        up['readable as a viewer fetches them'],
        'captions readable as a viewer fetches them after Approve',
      ).not.toBeNull();

      const hidden = await takeDown(page, CAPTIONS_STORY);
      maybePublished = false;
      const gone = await secondsUntil(hidden, LIMIT_MS, {
        'no longer stored': async () => (await captions.stored()) === 404,
        'no longer readable as a viewer fetches them': async () =>
          (await captions.viewer()) === 404,
      });
      printTimes('Take down', gone, LIMIT_MS);
      expect(
        gone['no longer stored'],
        'captions deleted at Bunny after Take down',
      ).not.toBeNull();
      expect(
        gone['no longer readable as a viewer fetches them'],
        'captions no longer readable as a viewer fetches them after Take down (TC17)',
      ).not.toBeNull();
    } finally {
      if (maybePublished) await cleanUp(page, CAPTIONS_STORY);
    }
  });

  test('a Moderator publishes a story with a picture and takes it down (REQ-MOD-158, REQ-MOD-057)', async ({
    page,
  }) => {
    await signInAsStaff(page, 'Moderator');
    let maybePublished = true;
    try {
      await approve(page, PICTURE_STORY);
      await takeDown(page, PICTURE_STORY);
      maybePublished = false;
    } finally {
      if (maybePublished) await cleanUp(page, PICTURE_STORY);
    }
  });

  test('a Moderator is refused an Admin-only page (REQ-MOD-018)', async ({
    page,
  }) => {
    await signInAsStaff(page, 'Moderator');
    await page.goto('/admin/limits');
    await expect(page.locator('[data-admin-refused]')).toHaveText(
      'This page is for admins.',
    );
    await expect(page.getByLabel('Longest story')).toHaveCount(0);
  });
});

test('an Admin opens an Admin-only page (REQ-ACC-019)', async ({ page }) => {
  await signInAsStaff(page, 'Admin');
  await page.goto('/admin/limits');
  // The limits themselves come from api-admin, which checks the role again.
  await expect(page.getByLabel('Longest story')).toBeVisible();
});
