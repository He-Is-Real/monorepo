import { expect, type Locator, type Page } from '@heisreal/policy-watch';
import { SecretManagerServiceClient } from '@google-cloud/secret-manager';
import BUNNY_MEDIA from '../src/app/bunny-media.json';
import { DEV_PROJECT } from '../src/app/config';
import { API_USER_URL } from './playwright.config';
import { clerkEmailBox, codeSent } from './clerk-card';

// A video story shared on dev as a person shares it, for the developer tests
// (story-upload.developer.ts, story-transcript.developer.ts). The test user (a `+clerk_test`
// address: Clerk's dev instance takes the fixed code 424242) is signed up on first use and ticks
// the boxes a person would (plan 4e): the terms of use step the first time (or after the terms
// change), then the testimony consent on /share the first time it shares (or after it changes).
// It leaves the optional social media sharing box unticked. It's a trusted submitter on dev
// (dev-seed's testAccounts), so the weekly limit doesn't stop a second run; until a reset has
// marked it, it may submit once a week, and startVideoStory says so before uploading anything.
export const TEST_USER = 'upload-behaviour+clerk_test@example.com';
const TEST_CODE = '424242';
const STREAM_API = `https://video.bunnycdn.com/library/${BUNNY_MEDIA.libraryId}`;

/**
 * How long submitForReview waits for Bunny to read a video's length: its free-tier encoding
 * queue sometimes takes 10 minutes or more to start (seen on 14 December 2026).
 */
export const PROCESSING_WAIT_MS = 20 * 60_000;

let libraryKey: Promise<string> | undefined;

/** The Stream library key, from Secret Manager with your gcloud ADC (read once). */
function streamKey(): Promise<string> {
  libraryKey ??= new SecretManagerServiceClient()
    .accessSecretVersion({
      name: `projects/${DEV_PROJECT}/secrets/bunny-stream-api-key/versions/latest`,
    })
    .then(([version]) => {
      const key = version.payload?.data?.toString() ?? '';
      expect(key, 'the Stream library key').not.toBe('');
      return key;
    });
  return libraryKey;
}

/** A call to the dev Stream library's API with its key. */
export async function stream(path: string, method = 'GET') {
  return fetch(`${STREAM_API}${path}`, {
    method,
    redirect: 'error',
    headers: { AccessKey: await streamKey(), Accept: 'application/json' },
  });
}

/** A call to api-user with the signed-in person's Clerk session, as web makes it. */
export function asPerson(
  page: Page,
  path: string,
  init: { method?: string; headers?: Record<string, string> } = {},
) {
  return page.evaluate(
    async ({ url, init }) => {
      const token = await (
        window as unknown as {
          Clerk: { session: { getToken(): Promise<string> } };
        }
      ).Clerk.session.getToken();
      const res = await fetch(url, {
        ...init,
        headers: { ...init.headers, authorization: `Bearer ${token}` },
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    },
    { url: `${API_USER_URL}${path}`, init },
  );
}

/**
 * Ticks a box as a person does, on its label (the 44 px target; the native box is
 * visually hidden).
 */
export async function tick(box: Locator) {
  await box.locator('xpath=ancestor::label[1]').click();
  await expect(box).toBeChecked();
}

/**
 * Signs in from /share and comes back to it. The header's account bootstrap (GET /v1/account)
 * says whether the person is on the latest terms of use: if not, the header takes them to the
 * terms step and back (plan 4e), and they tick its one box. Either way the share flow then loads.
 */
async function signIn(page: Page) {
  await page.goto('/share');
  await page
    .getByRole('main')
    .getByRole('link', { name: 'Sign in', exact: true })
    .click();
  await (await clerkEmailBox(page)).fill(TEST_USER);
  const sent = codeSent(page);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByLabel(/verification code/i)).toBeVisible();
  expect((await sent).ok()).toBe(true);
  const bootstrap = page.waitForResponse(
    (r) =>
      new URL(r.url()).origin === new URL(API_USER_URL).origin &&
      new URL(r.url()).pathname === '/v1/account' &&
      r.request().method() === 'GET',
    { timeout: 45_000 },
  );
  await page.keyboard.type(TEST_CODE);
  const account = (await (await bootstrap).json()) as {
    termsOfUse: { upToDate: boolean };
  };
  if (!account.termsOfUse.upToDate) {
    await expect(page).toHaveURL(/\/consent\/terms\?redirect_url=%2Fshare$/, {
      timeout: 45_000,
    });
    await tick(page.getByRole('main').getByRole('checkbox'));
    await page
      .getByRole('main')
      .getByRole('button', { name: 'Continue', exact: true })
      .click();
  }
  await expect(page).toHaveURL(/\/share$/, { timeout: 45_000 });
  await expect(
    page.getByRole('heading', { name: 'How would you like to share?' }),
  ).toBeVisible({ timeout: 45_000 });
}

/** This run's story and video, as far as it got: what cleanUp removes. */
export interface Shared {
  storyId?: string;
  videoId?: string;
}

/**
 * Watches for this run's draft, from its create's answer, so cleanup has it even if the upload
 * request fails. Call before startVideoStory.
 */
export function watchShare(page: Page): Shared {
  const shared: Shared = {};
  page.on('response', (r) => {
    if (
      r.request().method() === 'POST' &&
      r.url() === `${API_USER_URL}/v1/stories` &&
      r.status() === 201
    ) {
      void r
        .json()
        .then((b: { id?: string }) => {
          shared.storyId ??= b.id;
        })
        .catch(() => undefined);
    }
  });
  return shared;
}

/**
 * Signs in and uploads `clip` (named `story.mp4`) at /share as a new video story titled `title`,
 * up to "Uploaded". Returns the story id and Bunny video id that api-user signed the upload for.
 */
export async function startVideoStory(
  page: Page,
  shared: Shared,
  clip: string,
  title: string,
): Promise<{ storyId: string; videoId: string }> {
  await signIn(page);
  // The test needs a submission to spend: say so plainly, before anything is uploaded.
  const limits = await asPerson(page, '/v1/account/limits');
  expect(limits.status).toBe(200);
  expect(
    limits.body.submissions.nextAvailableAt,
    `${TEST_USER} has used its weekly submissions: it isn't a trusted submitter on dev yet (dev-seed's testAccounts, then "Reset dev data")`,
  ).toBeNull();

  await page.getByText('Upload a video file').click();
  // Which steps this person sees: "Your data" only until they've agreed to the latest
  // testimony consent (plan 4e: the first time, or a redline after it changes).
  const askTestimony = await page
    .getByRole('navigation', { name: 'Steps' })
    .getByText(/Your data/)
    .count();
  await page.getByRole('button', { name: 'Share my video' }).click();
  if (askTestimony) {
    await expect(
      page.getByRole('heading', {
        name: /^(Your story and your data|Our testimony consent has changed)$/,
      }),
    ).toBeVisible();
    await tick(page.getByRole('main').getByRole('checkbox'));
    await page
      .getByRole('main')
      .getByRole('button', { name: 'Continue', exact: true })
      .click();
  }
  await expect(
    page.getByRole('heading', { name: 'Prepare your story' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Upload my video' }).click();
  await page.getByLabel('Title').fill(title);
  const target = page.waitForResponse(
    (r) => r.url().startsWith(API_USER_URL) && r.url().endsWith('/upload-url'),
  );
  await page.getByLabel('Choose a file').setInputFiles(clip);
  const signed = (await (await target).json()) as {
    id: string;
    headers: { VideoId: string };
  };
  shared.storyId ??= signed.id;
  expect(signed.id).toBe(shared.storyId);
  shared.videoId = signed.headers.VideoId;
  await expect(page.getByText(/^Uploaded: story\.mp4/)).toBeVisible({
    timeout: 60_000,
  });
  return { storyId: signed.id, videoId: shared.videoId };
}

/**
 * From "Uploaded" to "Thank you": one theme, the sharing box left unticked, then "Submit for
 * review" once Bunny has read the video's length.
 */
export async function submitForReview(page: Page, videoId: string) {
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Add some details' }),
  ).toBeVisible();
  // One theme (the default minimum at submit is one; highlighted ones come first).
  await tick(page.getByRole('main').getByRole('checkbox').first());
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Review and submit' }),
  ).toBeVisible();
  // The optional social media sharing box is offered unticked, and left so: no test story is
  // shared beyond heisreal.today.
  const sharing = page.locator('[data-sharing-box]').getByRole('checkbox');
  if (await sharing.count()) await expect(sharing).not.toBeChecked();

  // Submit takes the video once Bunny has read its length (otherwise 409 media_processing,
  // "try again in a minute"), so wait for Bunny to have it, then submit once.
  await expect
    .poll(
      async () =>
        (
          (await (await stream(`/videos/${videoId}`)).json()) as {
            length: number;
          }
        ).length,
      { timeout: PROCESSING_WAIT_MS, intervals: [5_000] },
    )
    .toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Submit for review' }).click();
  await expect(
    page.getByRole('heading', { name: 'Thank you for sharing your story' }),
  ).toBeVisible({ timeout: 30_000 });
}

/**
 * Nothing stays, pass or fail. As the person would: delete the story (in any state), which
 * deletes its video at Bunny. The video goes directly too, in case the story never got it or the
 * delete failed. A cleanup error is reported on its own (soft), so it never hides the test's own
 * failure. Its agreements stay on its account, as anyone's would.
 */
export async function cleanUp(page: Page, shared: Shared) {
  const cleanupErrors: string[] = [];
  const attempt = async (what: string, step: () => Promise<void>) => {
    try {
      await step();
    } catch (err) {
      cleanupErrors.push(`${what}: ${(err as Error).message}`);
    }
  };
  const { storyId, videoId } = shared;
  if (storyId) {
    await attempt('remove the story', () => removeStory(page, storyId));
  }
  if (videoId) {
    await attempt('remove the video', async () => {
      const res = await stream(`/videos/${videoId}`, 'DELETE');
      expect.soft([200, 404], 'delete the video').toContain(res.status);
      expect
        .soft((await stream(`/videos/${videoId}`)).status, 'the video is gone')
        .toBe(404);
    });
  }
  expect.soft(cleanupErrors, 'cleanup').toEqual([]);
}

/** Deletes the story, in whatever state it is, as the person would. */
async function removeStory(page: Page, storyId: string) {
  const id = encodeURIComponent(storyId);
  const mine = await asPerson(page, `/v1/account/stories/${id}`);
  if (mine.status === 200) {
    const deleted = await asPerson(page, `/v1/stories/${id}`, {
      method: 'DELETE',
      headers: { 'if-match': `"${mine.body.version}"` },
    });
    expect.soft(deleted.status, 'delete the story').toBe(204);
  }
  expect
    .soft(
      (await asPerson(page, `/v1/account/stories/${id}`)).status,
      'the story is gone',
    )
    .toBe(404);
}
