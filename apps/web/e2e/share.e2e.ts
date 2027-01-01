import { randomUUID } from 'node:crypto';
import {
  type APIRequestContext,
  expect,
  type Locator,
  type Page,
  type Request,
  type Route,
  test,
} from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import {
  accountButton,
  enlargeText,
  expectAllTargets,
  expectTarget,
  expectNoHorizontalOverflow,
  expectWholeWords,
  referenceOfTrace,
  shots,
  STORY_BOXES,
  tickStoryBoxes,
  withReference,
} from './helpers';
import { sentReference, shownReference } from './no-answer';
import { fromPrepare } from './recorder';
import { fixtureToken, STUB_USER_URL, WEB_SIGNED_IN_URL } from './servers';
import { NO_ANSWER } from '../src/lib/try-again-later';

// Share your story (M2 plan PR 4, written stories), on the signed-in server against the stub
// api-user (stub-api-user.mjs, checked against api-user.yaml in contract.e2e.ts). Each test is
// its own person: a session seeded in the stub and set in the page's localStorage, so tests
// running at once share nothing. The real api-user and database behaviour behind these
// answers is apps/api-user/integration/stories.int-spec.ts.

const SHARE = `${WEB_SIGNED_IN_URL}/share`;
const TEXT =
  'I was lost for years, and I did not think anyone could reach me. '.repeat(5);
/** The testimony consent's box (plan 4e), before a first story. */

interface Seed {
  settings?: Record<string, number>;
  /**
   * Plan 4e, SP1: the versions agreed (default: the latest terms, no testimony consent; the latest
   * sharing principles for someone with a testimony consent, else none).
   */
  terms?: number | null;
  testimony?: number | null;
  principles?: number | null;
  /** Texts whose next agreement answers 409 `agreement_version_changed` once. */
  staleOnce?: string[];
  /** The only sharing consent version the sharing box is accepted at (default: the latest). */
  sharingLatest?: number;
  trusted?: boolean;
  stories?: Record<string, unknown>[];
}

/** A new person for this test: their session in the stub, and in the page's storage. */
async function person(page: Page, request: APIRequestContext, seed: Seed) {
  const id = randomUUID().replace(/-/g, '');
  const res = await request.post(`${STUB_USER_URL}/__e2e/sessions/${id}`, {
    data: seed,
  });
  expect(res.status()).toBe(204);
  const setSession = await page.addInitScript((session) => {
    window.localStorage.setItem('e2e-session', session);
  }, id);
  const auth = { authorization: `Bearer ${fixtureToken(id)}` };
  return {
    /** Stops this person's session being set on later loads (init scripts run in no set order). */
    leaveTab: () => setSession.dispose(),
    /** The agreements the page sent to api-user (plan 4e), in order. */
    agreed: async () =>
      (
        await (
          await request.get(`${STUB_USER_URL}/__e2e/sessions/${id}/agreed`)
        ).json()
      ).requests as { document: string; version: number }[],
    /** Where the person stands with the agreements, changed while the page is open. */
    agreements: async (set: {
      terms?: number;
      testimony?: number;
      principles?: number;
    }) =>
      expect(
        (
          await request.post(
            `${STUB_USER_URL}/__e2e/sessions/${id}/agreements`,
            {
              data: set,
            },
          )
        ).ok(),
      ).toBe(true),
    /** An admin deletes a theme (in this person's stub session). */
    deleteTheme: async (theme: string) =>
      expect(
        (
          await request.post(
            `${STUB_USER_URL}/__e2e/sessions/${id}/delete-theme?id=${theme}`,
          )
        ).status(),
      ).toBe(204),
    /** A background write (as processing finishing does) moves the story's version on, nothing else. */
    processed: async (story: string) =>
      expect(
        (
          await request.post(
            `${STUB_USER_URL}/__e2e/sessions/${id}/processed?story=${story}`,
          )
        ).status(),
      ).toBe(204),
    /** Another tab saves a change: a merge patch at the version it read. */
    editElsewhere: async (story: string, version: number, patch: object) =>
      expect(
        (
          await request.patch(`${STUB_USER_URL}/v1/stories/${story}`, {
            headers: {
              ...auth,
              'content-type': 'application/merge-patch+json',
              'if-match': `"${version}"`,
            },
            data: patch,
          })
        ).status(),
      ).toBe(200),
    /** Another device deletes the story. */
    deleteElsewhere: async (story: { id: string; version: number }) =>
      expect(
        (
          await request.delete(`${STUB_USER_URL}/v1/stories/${story.id}`, {
            headers: { ...auth, 'if-match': `"${story.version}"` },
          })
        ).ok(),
      ).toBe(true),
    /** The person's stories as api-user has them. */
    stories: async () =>
      (
        await (
          await request.get(`${STUB_USER_URL}/v1/account/stories`, {
            headers: auth,
          })
        ).json()
      ).data as {
        id: string;
        version: number;
        status: string;
        title: string;
        body: string;
        bylineName: string | null;
        themes: { id: string }[];
        socialMediaSharingConsent: { version: number } | null;
        primaryFormat: string;
      }[],
  };
}

/** Signed up: on the latest terms of use, no testimony consent yet (the stub's default). */
const SIGNED_UP: Seed = {};
const step = (page: Page, name: string | RegExp) =>
  expect(
    page.getByRole('heading', {
      level: 2,
      name,
      exact: typeof name === 'string',
    }),
  ).toBeFocused();
/** Ticks a consent box: the page's own box, not the words in the document. */
const tick = (page: Page, words: RegExp) =>
  page.locator('label').filter({ hasText: words }).click();
const saved = (page: Page) =>
  expect(page.locator('[data-save-state]')).toHaveAttribute(
    'data-save-state',
    'saved',
  );

async function toWrite(page: Page) {
  await page.goto(SHARE);
  await page.getByRole('button', { name: 'Write my story' }).click();
  await step(page, 'Your story and your data');
  await tickStoryBoxes(page);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await step(page, 'Prepare your story');
  await page.getByRole('button', { name: 'Start writing' }).click();
  await step(page, 'Write your story');
}

/** Copy buttons write here instead of the system clipboard, so the test can read what was copied. */
const fakeClipboard = (page: Page) =>
  page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'clipboard', {
      get: () => ({
        writeText: async (text: string) => {
          (window as unknown as { copied?: string }).copied = text;
        },
      }),
    });
  });
const copied = (page: Page) =>
  page.evaluate(() => (window as unknown as { copied?: string }).copied);
/** A field of the step's form (by its exact name: "Your unsaved changes" names its words too). */
const field = (page: Page, name: string) =>
  page.getByRole('textbox', { name, exact: true });
const unsavedPanel = (page: Page) =>
  page.getByRole('region', { name: 'Your unsaved changes' });
const askedToReload = (page: Page) =>
  page
    .getByRole('main')
    .getByRole('alert')
    .filter({ hasText: 'Reload to see the latest version' });

/**
 * Closes the page as a person closing the tab would (REQ-SAV-008): the type of the browser's own
 * question if one is asked (it's dismissed, so the page stays), or null when the page just closes.
 */
async function closeAsks(page: Page): Promise<string | null> {
  let asked: string | null = null;
  const onDialog = (d: { type(): string; dismiss(): Promise<void> }) => {
    asked = d.type();
    void d.dismiss();
  };
  page.on('dialog', onDialog);
  await page.close({ runBeforeUnload: true });
  await expect
    .poll(() => asked !== null || page.isClosed(), { timeout: 10_000 })
    .toBe(true);
  page.off('dialog', onDialog);
  return asked;
}

/** The site header's link `name` (in the menu on phones). */
async function headerLink(page: Page, name: string) {
  const link = page
    .getByRole('banner')
    .getByRole('link', { name, exact: true })
    .filter({ visible: true })
    .first();
  // On a phone the link is in the menu: one tap on Menu opens it.
  if (!(await link.isVisible()))
    await page.getByRole('button', { name: 'Menu' }).click();
  await link.click();
}

/**
 * Reloads the page as a person pressing reload would (REQ-SAV-008): the type of the browser's
 * own question if one is asked (dismissed, so the page stays), or null when it just reloads.
 */
async function reloadAsks(page: Page): Promise<string | null> {
  const asked = new Promise<string | null>((resolve) => {
    page.once('dialog', (d) => {
      resolve(d.type());
      void d.dismiss();
    });
    page.once('load', () => resolve(null));
  });
  void page.evaluate(() => window.location.reload()).catch(() => undefined);
  return asked;
}

/** The tab's storage throws whenever it is used, as in a browser that blocks it. */
const blockTabStorage = (page: Page) =>
  page.addInitScript(() =>
    Object.defineProperty(window, 'sessionStorage', {
      get() {
        throw new DOMException('Access is denied.', 'SecurityError');
      },
    }),
  );

/** Fills the tab's storage to its last character. */
const fillTabStorage = (page: Page) =>
  page.evaluate(() => {
    let n = 0;
    for (let size = 1 << 22; size >= 1; size >>= 1)
      try {
        for (;;) {
          window.sessionStorage.setItem(`other:${n}`, 'x'.repeat(size));
          n++;
        }
      } catch {
        // No room for one this long: shorter ones next.
      }
  });

/** Our server doesn't answer saves of a story; answers a way to let them through again. */
async function savesUnanswered(page: Page): Promise<() => Promise<void>> {
  const saves = `${STUB_USER_URL}/v1/stories/**`;
  await page.route(saves, (route) =>
    route.request().method() === 'PATCH'
      ? route.abort('connectionrefused')
      : route.fallback(),
  );
  return () => page.unroute(saves);
}
const saysOffline = (page: Page) =>
  expect(page.locator('[data-save-state]')).toHaveAttribute(
    'data-save-state',
    'offline',
  );

/** Whether this tab still holds words for the person that our server hasn't got. */
const unsavedLeft = (page: Page) =>
  page.evaluate(() =>
    Object.keys(window.sessionStorage).some((k) => {
      if (!k.startsWith('heisreal:share:')) return false;
      const v = JSON.parse(window.sessionStorage.getItem(k) ?? 'null');
      if (Array.isArray(v)) return v.length > 0;
      return (
        !!v?.local &&
        !!v?.saved &&
        JSON.stringify(v.local) !== JSON.stringify(v.saved)
      );
    }),
  );

/**
 * A saved draft, then the same story changed on another device while this tab types its own
 * words: this tab's save is refused and it asks to reload (REQ-SAV-001).
 */
/**
 * A story typed while its create got no answer, more words typed after it, then on "About" back
 * online: the create (with what it first sent) reaches the stub, and its answer waits. Answers a
 * way to let it through; after it, a save sends the words typed since.
 */
async function createHeld(page: Page): Promise<() => void> {
  await toWrite(page);
  const create = `${STUB_USER_URL}/v1/stories`;
  await page.route(create, (route) =>
    route.request().method() === 'POST'
      ? route.abort('connectionrefused')
      : route.fallback(),
  );
  await field(page, 'Title').fill('Written offline');
  await field(page, 'Your story').fill(TEXT);
  await expect(page.locator('[data-save-state]')).toHaveAttribute(
    'data-save-state',
    'offline',
  );
  await field(page, 'Your story').fill(`${TEXT} Typed after.`);
  await expect(page.locator('[data-save-state]')).toHaveAttribute(
    'data-save-state',
    'offline',
  );
  await headerLink(page, 'About');
  // Arrived before anything else happens: while it loads, a lost connection makes Next
  // load the whole page again, ending the create on its way, and a menu opened again closes when
  // the page arrives.
  await expect(page).toHaveURL(/\/about$/);
  await page.unroute(create);
  let release = () => undefined as void;
  const released = new Promise<void>((r) => (release = r));
  let creates = 0;
  await page.route(create, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    creates++;
    if (creates === 1) await released;
    return route.fallback();
  });
  await page.context().setOffline(true);
  await page.context().setOffline(false);
  await expect.poll(() => creates).toBe(1);
  return release;
}

/**
 * From the share page's first step, just come back to, to writing the story. Next keeps the page
 * and shows it for a moment as it was left, on the writing step, before the flow starts again
 * from its first step. That step shows only once the start has read what it needs, so waiting
 * for it is waiting for the start to be over. `created`: made on our server by now, so carried
 * on from the first step's list.
 */
async function fromFirstStep(page: Page, created: boolean) {
  if (created) {
    await page
      .getByRole('button', { name: 'Continue “Written offline”' })
      .click();
  } else {
    await page.getByRole('button', { name: 'Write my story' }).click();
    await page.getByRole('button', { name: 'Start writing' }).click();
  }
  await step(page, 'Write your story');
}

/** Stops the page's clock (installed already): from here only the test moves it. */
const stopClock = async (page: Page) =>
  page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);

/**
 * The page has dealt with every answer it got, and sent every request it was about to: one it
 * makes after them is answered.
 */
const caughtUp = (page: Page) =>
  page.evaluate(async () => {
    await fetch('/robots.txt', { cache: 'no-store' });
  });

/**
 * Presses “Share my …” (`press`) while old words' save isn't answered: the page waits for it until
 * 10 seconds have passed, and goes on then (REQ-SHR-169, REQ-SHR-172, REQ-SHR-173). `meanwhile` runs
 * while it waits.
 */
async function pressAndWait(
  page: Page,
  press: Locator,
  meanwhile?: () => Promise<unknown>,
) {
  await stopClock(page);
  await press.click();
  await expect(press).toBeDisabled();
  await meanwhile?.();
  await page.clock.fastForward(9_999);
  await caughtUp(page);
  await expect(press).toBeDisabled();
  await page.clock.fastForward(1);
  await step(page, 'Prepare your story');
  await page.clock.resume();
}

/** As `backToWriting`, while the story's create gets no answer: its words open after 10 seconds. */
async function backWhileCreating(page: Page) {
  await headerLink(page, 'Share your story');
  await page.clock.install();
  await pressAndWait(
    page,
    page.getByRole('button', { name: 'Write my story' }),
  );
  await page.getByRole('button', { name: 'Start writing' }).click();
  await step(page, 'Write your story');
}

/** From another page back to writing the story, by the site's own link (`fromFirstStep`). */
async function backToWriting(page: Page, created: boolean) {
  await headerLink(page, 'Share your story');
  await fromFirstStep(page, created);
}

/** On the writing step, `text` replaces the story's words and is saved. */
async function writeAndSave(page: Page, text: string) {
  await field(page, 'Your story').fill(text);
  await expect(field(page, 'Your story')).toHaveValue(text);
  await saved(page);
}

async function refusedSave(page: Page, me: Awaited<ReturnType<typeof person>>) {
  await toWrite(page);
  await field(page, 'Title').fill('Mine');
  await field(page, 'Your story').fill(TEXT);
  await saved(page);
  const [story] = await me.stories();
  await me.editElsewhere(story.id, story.version, {
    title: 'From my phone',
    body: `${TEXT} Theirs.`,
  });
  await field(page, 'Title').fill('My new title');
  await field(page, 'Your story').fill(`${TEXT} Mine.`);
  await expect(askedToReload(page)).toBeVisible();
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} scheme`, () => {
    test.use({ colorScheme: scheme });

    test('every step of the written flow fits the screen, with 44 px targets', async ({
      context,
      page,
      request,
    }, info) => {
      await person(page, request, SIGNED_UP);
      const fits = async (name: string, on = page) => {
        await expectNoHorizontalOverflow(on);
        await expectAllTargets(on);
        await shots(on, info.project.name, scheme, `share-${name}`, {
          signedIn: true,
        });
      };
      await page.goto(SHARE);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        'Share your story',
      );
      await expect(
        page.getByRole('heading', { name: 'How would you like to share?' }),
      ).toBeVisible();
      await fits('choose');
      await page.getByRole('button', { name: 'Write my story' }).click();
      await step(page, 'Your story and your data');
      await fits('consent');
      await tickStoryBoxes(page);
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      await step(page, 'Prepare your story');
      await fits('prepare');
      await page.getByRole('button', { name: 'Start writing' }).click();
      await step(page, 'Write your story');
      await page.getByLabel('Title').fill('How I found hope');
      await page.getByLabel('Your story').fill(TEXT);
      await fits('write');
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      await step(page, 'Add some details');
      await page.getByText('Healing', { exact: true }).click();
      await fits('details');
      // A theme pill is a label round a hidden checkbox, which expectAllTargets skips; a
      // one-letter theme is the narrowest.
      await expectTarget(
        page,
        page.locator('label', {
          has: page.getByRole('checkbox', { name: 'A', exact: true }),
        }),
      );
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      await step(page, 'Review and submit');
      await fits('review');
      await expectWholeWords(page, 'the share review');

      // The last step, for a story already sent (submitting is in the behaviour tests), in
      // a page of its own so that only this person's session is set in it.
      await page.close();
      const done = await context.newPage();
      await person(done, request, {
        testimony: 3,
        stories: [
          {
            id: 'sent',
            status: 'pending',
            title: 'How I found hope',
            body: TEXT,
            primaryFormat: 'written',
            themeIds: ['healing'],
          },
        ],
      });
      await done.goto(`${SHARE}?draft=sent`);
      await expect(
        done.getByRole('heading', {
          level: 2,
          name: 'Thank you for sharing your story',
        }),
      ).toBeVisible();
      await fits('done', done);
    });
  });
}

// WCAG 1.4.4 on the smallest phone: at 200% text the boxes' wording keeps a readable column
// (round 3 review: it once had ~44 px, two or three letters a line, which the overflow check
// can't see because the words wrap anywhere). Measured, not just "fits".
test('at 200% text on a 320 px phone, the testimony consent and sharing boxes keep a readable column', async ({
  page,
  request,
}, info) => {
  test.skip(info.project.name !== 'phone-320', 'the smallest phone');
  await enlargeText(page);
  await person(page, request, {
    ...SIGNED_UP,
    stories: [
      {
        id: 'zoomed',
        title: 'Almost there',
        body: TEXT,
        primaryFormat: 'written',
        themeIds: ['hope'],
      },
    ],
  });
  const readable = async (words: RegExp) => {
    const label = page.locator('label').filter({ hasText: words });
    await expect(label).toBeVisible();
    const width = (await label.locator(':scope > span').last().boundingBox())
      ?.width;
    expect(width ?? 0, 'the box’s words have a column').toBeGreaterThan(150);
    await expectNoHorizontalOverflow(page);
  };
  await page.goto(SHARE);
  await page.getByRole('button', { name: 'Continue “Almost there”' }).click();
  await step(page, 'Your story and your data');
  await readable(STORY_BOXES.consent);
  await readable(STORY_BOXES.principles);
  await tickStoryBoxes(page);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await step(page, 'Write your story');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await step(page, 'Review and submit');
  await readable(/sharing this story on social media/);
});

test('“Your unsaved changes” fits the screen, with 44 px targets (REQ-SAV-006)', async ({
  page,
  request,
}, info) => {
  const me = await person(page, request, SIGNED_UP);
  await refusedSave(page, me);
  await askedToReload(page).getByRole('button', { name: 'Reload' }).click();
  await expect(unsavedPanel(page)).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
  await shots(page, info.project.name, 'light', 'share-unsaved-changes', {
    signedIn: true,
  });
});

test.describe('behaviour', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop',
    );
  });

  test('the whole written flow, to “waiting for review”: Anonymous unless a name is chosen (REQ-SHR-002, REQ-SHR-003)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    await page.getByLabel('Title').fill('How I found hope');
    await page.getByLabel('Your story').fill(TEXT);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Add some details');
    await page.getByText('Healing', { exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Review and submit');
    await expect(page.getByText('Anonymous')).toBeVisible();
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await step(page, 'Thank you for sharing your story');
    expect(await me.stories()).toMatchObject([
      { status: 'pending', title: 'How I found hope', bylineName: null },
    ]);
  });

  // Joel, 2026-11-22: aligned answer rows, each link lined up with its label
  // (not floating in its 44 px tap area), and an empty optional answer said in words with "Add".
  test('Review and submit lists the answers in aligned rows; a written story has one text, asked for once (REQ-SHR-021, REQ-SHR-022, REQ-SHR-001)', async ({
    page,
    request,
  }) => {
    await person(page, request, SIGNED_UP);
    await toWrite(page);
    await page.getByLabel('Title').fill('How I found hope');
    await page.getByLabel('Your story').fill(TEXT);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Add some details');
    // Its text was written on the step before: Details asks for no second one.
    await expect(page.getByRole('main').locator('textarea')).toHaveCount(0);
    await page.getByText('Healing', { exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Review and submit');
    await expect(page.locator('dt', { hasText: 'Your story' })).toHaveCount(1);
    await expect(page.getByText('None added (optional)')).toHaveCount(0);

    // Each link's word sits on its label's line.
    const change = page.getByRole('button', { name: 'Change title' });
    const label = page.locator('dt', { hasText: 'Title' });
    // Both at the same moment: the page can still be scrolling to the step's start.
    const apart = await change.evaluate(
      (link, title) => {
        const middle = (el: Element) => {
          const { y, height } = el.getBoundingClientRect();
          return y + height / 2;
        };
        return Math.abs(middle(title as Element) - middle(link));
      },
      await label.elementHandle(),
    );
    expect(apart).toBeLessThanOrEqual(2);
    await expectTarget(page, change);

    await change.click();
    await step(page, 'Write your story');
  });

  test('the story is saved as it’s written, with the first name chosen (REQ-SHR-002, REQ-SHR-004, REQ-SHR-032)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    // Nothing is stored before it has a title and some text.
    await page.getByLabel('Title').fill('Found');
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'unsaved',
    );
    expect(await me.stories()).toEqual([]);
    await page.getByLabel('Your story').fill(TEXT);
    await saved(page);
    await expect(page).toHaveURL(/\/share\?draft=/);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByLabel(/Your first name/).fill('  Sam ');
    await saved(page);
    expect(await me.stories()).toMatchObject([
      {
        status: 'editing',
        title: 'Found',
        body: TEXT,
        bylineName: 'Sam',
      },
    ]);
    // The prompts were guidance only: nothing of them is stored.
    expect(JSON.stringify(await me.stories())).not.toContain(
      'life like before',
    );
  });

  // Drafts (Joel, 2026-11-14): people needn't write their story in one go. "Save Draft and Exit"
  // shows what autosave is doing (Joel, 2026-11-22): "Saving…" and greyed while it saves, then
  // ready again. It waits for the save, then goes to My submissions, where the draft is listed.
  test('“Save Draft and Exit” shows the save, waits for it, then My submissions lists the draft to continue (REQ-SAV-002, REQ-SHR-026, REQ-SHR-028)', async ({
    page,
    request,
  }) => {
    await person(page, request, SIGNED_UP);
    await toWrite(page);
    const exit = page.getByRole('button', { name: 'Save Draft and Exit' });
    const saving = page.getByRole('button', { name: 'Saving…' });
    // Every save is held until the test lets it through.
    let release!: () => void;
    let held = new Promise<void>((r) => (release = r));
    let arrived!: () => void;
    let arrival = new Promise<void>((r) => (arrived = r));
    await page.route(`${STUB_USER_URL}/v1/stories**`, async (route) => {
      const method = route.request().method();
      if (method !== 'POST' && method !== 'PATCH') return route.fallback();
      if (route.request().url().includes('/upload-url'))
        return route.fallback();
      arrived();
      await held;
      return route.fallback();
    });
    const next = () => {
      held = new Promise<void>((r) => (release = r));
      arrival = new Promise<void>((r) => (arrived = r));
    };

    await page.getByLabel('Title').fill('Come back to it');
    await page.getByLabel('Your story').fill(TEXT);
    await arrival;
    await expect(saving).toBeDisabled();
    await expect(exit).toHaveCount(0);
    const first = release;
    next();
    first();
    await expect(exit).toBeEnabled();
    // Screen readers still hear it.
    await expect(page.locator('[data-save-state]')).toHaveText('Draft saved');

    // A change not saved yet: Save Draft and Exit waits for it before leaving.
    await page.getByLabel('Title').fill('Come back to it later');
    await exit.click();
    await arrival;
    await expect(saving).toBeDisabled();
    await expect(page).toHaveURL(/\/share/);
    release();
    await expect(page).toHaveURL(/\/my-submissions$/);
    await expect(
      page.getByRole('heading', { name: 'My submissions' }),
    ).toBeVisible();
    const row = page.locator('li').filter({ hasText: 'Come back to it later' });
    await expect(row.getByText('Draft', { exact: true })).toBeVisible();
    await row.getByRole('link', { name: 'Continue' }).click();
    // Opened from a link, as after a reload: the step is shown (focus moves only between steps).
    await expect(
      page.getByRole('heading', { level: 2, name: 'Write your story' }),
    ).toBeVisible();
    await expect(page.getByLabel('Title')).toHaveValue('Come back to it later');
    await expect(page.getByLabel('Your story')).toHaveValue(TEXT);
  });

  test('“Save Draft and Exit” before a draft can be saved stays, and says what it needs (REQ-SHR-029)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    await page.getByLabel('Title').fill('Only a title');
    await page.getByRole('button', { name: 'Save Draft and Exit' }).click();
    await expect(
      page
        .getByRole('alert')
        .filter({ hasText: 'Add a title and some of your story first' }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/share/);
    expect(await me.stories()).toEqual([]);
  });

  // Codex review of the share flow tidy, round 1: text brought back after a reload counts as
  // typed, so "Save Draft and Exit" never leaves it behind unsaved.
  test('“Save Draft and Exit” on an incomplete draft brought back after a reload stays, and says what it needs (REQ-SHR-029)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    await page.getByLabel('Title').fill('Only a title');
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'unsaved',
    );
    await page.reload();
    await page.getByRole('button', { name: 'Write my story' }).click();
    await page.getByRole('button', { name: 'Start writing' }).click();
    await expect(page.getByLabel('Title')).toHaveValue('Only a title');
    await page.getByRole('button', { name: 'Save Draft and Exit' }).click();
    await expect(
      page
        .getByRole('alert')
        .filter({ hasText: 'Add a title and some of your story first' }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/share/);
    expect(await me.stories()).toEqual([]);
  });

  test('“Save Draft and Exit” on a complete draft brought back after a reload saves it, then My submissions lists it (REQ-SHR-034, REQ-SAV-010)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    // Kept in this tab only while the server can't be reached.
    await page.route(`${STUB_USER_URL}/v1/stories**`, (route) =>
      route.abort('connectionrefused'),
    );
    await page.getByLabel('Title').fill('Kept for later');
    await page.getByLabel('Your story').fill(TEXT);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'offline',
    );
    // Loaded again, the page sends it at once, so it is a draft to carry on (REQ-SHR-164).
    await page.unroute(`${STUB_USER_URL}/v1/stories**`);
    await page.reload();
    await page
      .getByRole('button', { name: 'Continue “Kept for later”' })
      .click();
    await expect(page.getByLabel('Your story')).toHaveValue(TEXT);
    await page.getByRole('button', { name: 'Save Draft and Exit' }).click();
    await expect(page).toHaveURL(/\/my-submissions$/);
    const row = page.locator('li').filter({ hasText: 'Kept for later' });
    await expect(row.getByText('Draft', { exact: true })).toBeVisible();
    expect(await me.stories()).toMatchObject([
      { status: 'editing', title: 'Kept for later', body: TEXT },
    ]);
  });

  // The field's maxLength counted UTF-16 units, so an emoji took two of the 140 and the
  // title stopped at 70 emoji, though api-user and the database count it as one.
  test('a title of 140 emoji fits: each counts as one character, as the server counts it (REQ-SHR-038)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    const title = page.getByLabel('Title');
    await title.fill('🙏'.repeat(141));
    await expect(title).toHaveValue('🙏'.repeat(140));
    await expect(page.getByText('140 / 140 characters.')).toBeVisible();
    await page.getByLabel('Your story').fill(TEXT);
    await page.getByRole('button', { name: 'Save Draft and Exit' }).click();
    await expect(page).toHaveURL(/\/my-submissions$/);
    expect(await me.stories()).toMatchObject([
      { status: 'editing', title: '🙏'.repeat(140) },
    ]);
  });

  // At 140 characters the field refuses only what is typed or pasted, as a native maxLength
  // did: never the words already there, wherever the caret is (review of #481: typing at the
  // start of a full title dropped its last character).
  test('a full title refuses what is typed or pasted, wherever the caret is, and keeps its own words (REQ-SHR-038)', async ({
    page,
    request,
  }) => {
    await person(page, request, SIGNED_UP);
    await toWrite(page);
    const title = page.getByLabel('Title');
    const caretAt = (start: number, end = start) =>
      title.evaluate(
        (el: HTMLInputElement, [s, e]) => el.setSelectionRange(s, e),
        [start, end],
      );
    const caret = () =>
      title.evaluate((el: HTMLInputElement) => [
        el.selectionStart,
        el.selectionEnd,
      ]);
    const full = `${'a'.repeat(139)}Z`;
    await title.fill(full);
    await expect(title).toHaveValue(full);
    // Typed at the start and in the middle of a full title: refused, the caret stays put.
    await caretAt(0);
    await page.keyboard.type('X');
    await expect(title).toHaveValue(full);
    expect(await caret()).toEqual([0, 0]);
    await caretAt(70);
    await page.keyboard.type('Y');
    await expect(title).toHaveValue(full);
    expect(await caret()).toEqual([70, 70]);
    // Pasted over a selection: the selection goes, the paste fills the room left, and the
    // words after the selection stay.
    await title.fill('Hello world, again');
    await caretAt(6, 11);
    await page.keyboard.insertText('b'.repeat(200));
    const pasted = `Hello ${'b'.repeat(127)}, again`;
    await expect(title).toHaveValue(pasted);
    expect(await caret()).toEqual([133, 133]);
    // An emoji is one character: the 140th fits, a 141st doesn't.
    await title.fill('a'.repeat(139));
    await page.keyboard.type('🙏');
    await expect(title).toHaveValue(`${'a'.repeat(139)}🙏`);
    await page.keyboard.type('🙏');
    await expect(title).toHaveValue(`${'a'.repeat(139)}🙏`);
    await expect(page.getByText('140 / 140 characters.')).toBeVisible();
  });

  // A word being composed (an input method: Chinese, Japanese, Korean, phonetic keyboards) is
  // left alone until it is chosen; only then is the limit applied, and only then does the draft
  // change (review of #481: a pause while composing autosaved a 141-character title, which the
  // server refused). The page's clock is driven, so the autosave's wait passes at once.
  test('a title near the limit keeps an input method’s composition until a character is chosen, and saves nothing over the limit meanwhile (REQ-SHR-038)', async ({
    page,
    request,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'composition is driven through CDP');
    await page.clock.install();
    const me = await person(page, request, SIGNED_UP);
    const sent: string[] = [];
    page.on('request', (r) => {
      if (!r.url().startsWith(`${STUB_USER_URL}/v1/stories`)) return;
      const title = (r.postDataJSON() as { title?: unknown } | null)?.title;
      if (typeof title === 'string') sent.push(title);
    });
    await toWrite(page);
    const title = page.getByLabel('Title');
    const start = 'a'.repeat(139);
    await page.getByLabel('Your story').fill(TEXT);
    await title.fill(start);
    await page.clock.runFor(2_000);
    await saved(page);
    await title.evaluate((el: HTMLInputElement) =>
      el.setSelectionRange(139, 139),
    );
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', {
      text: 'ni',
      selectionStart: 2,
      selectionEnd: 2,
    });
    await expect(title).toHaveValue(`${start}ni`);
    // A pause longer than the autosave's wait, mid-word.
    await page.clock.runFor(2_000);
    await saved(page);
    expect(sent.filter((t) => [...t.trim()].length > 140)).toEqual([]);
    await cdp.send('Input.insertText', { text: '你' });
    await expect(title).toHaveValue(`${start}你`);
    await expect(page.getByText('140 / 140 characters.')).toBeVisible();
    await page.clock.runFor(2_000);
    await saved(page);
    expect(sent.filter((t) => [...t.trim()].length > 140)).toEqual([]);
    expect((await me.stories())[0].title).toBe(`${start}你`);
  });

  // Reload puts the latest version on the page; a word begun in the title while that version was
  // still on its way ended by saving the old title over it.
  test('a word being composed in the title as Reload brings the latest version never puts the old title back (REQ-SAV-006, REQ-SAV-001)', async ({
    page,
    request,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'composition is driven through CDP');
    const me = await person(page, request, SIGNED_UP);
    await refusedSave(page, me);
    const [{ id }] = await me.stories();
    let arrive = () => undefined as void;
    const arrived = new Promise<void>((r) => (arrive = r));
    let reads = 0;
    await page.route(
      `${STUB_USER_URL}/v1/account/stories/${id}`,
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        reads++;
        await arrived;
        return route.fallback();
      },
    );
    await page.getByRole('button', { name: 'Reload', exact: true }).click();
    await expect.poll(() => reads).toBe(1);
    const title = field(page, 'Title');
    await title.focus();
    await page.keyboard.press('End');
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', {
      text: 'ni',
      selectionStart: 2,
      selectionEnd: 2,
    });
    await expect(title).toHaveValue('My new titleni');
    arrive();
    // The story's text is the latest version's: it has arrived.
    await expect(field(page, 'Your story')).toHaveValue(`${TEXT} Theirs.`);
    await expect(title).toHaveValue('From my phone');
    // The keyboard goes on. Chromium ended the word begun on the old title as that was replaced,
    // and begins a new one (`compositionstart`): it goes on the latest title, never the old one.
    for (const text of ['nih', 'nihao'])
      await cdp.send('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
    await cdp.send('Input.insertText', { text: '你好' });
    await expect(title).toHaveValue('From my phone你好');
    await title.blur();
    await expect(title).toHaveValue('From my phone你好');
    // What is typed after it is saved, on the latest title.
    await title.focus();
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await expect(title).toHaveValue('From my phone你好!');
    await saved(page);
    await expect
      .poll(async () => (await me.stories())[0].title)
      .toBe('From my phone你好!');
  });

  test('the 200-character minimum is explained, not just refused (REQ-SHR-036, REQ-SHR-141)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    await page.getByLabel('Title').fill('Short');
    await expect(page.getByText('5 / 140 characters.')).toBeVisible();
    await page.getByLabel('Your story').fill('Only a few words.');
    await expect(page.getByText('17 / 10,000 characters')).toBeVisible();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Add some details');
    await page.getByText('Healing', { exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      'needs at least 200 characters',
    );
    await page.getByRole('button', { name: 'Keep writing' }).click();
    await step(page, 'Write your story');
    expect((await me.stories())[0].status).toBe('editing');
  });

  test('the page shows and applies the admin’s limits, not numbers of its own (REQ-SHR-035)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, {
      ...SIGNED_UP,
      settings: { storyTextMin: 50, storyTextMax: 400 },
    });
    await toWrite(page);
    await page.getByLabel('Your story').fill('x'.repeat(401));
    await expect(page.getByLabel('Your story')).toHaveValue('x'.repeat(400));
    await page.getByLabel('Title').fill('Short and allowed');
    await page.getByLabel('Your story').fill('x'.repeat(60));
    await expect(
      page.getByText('60 / 400 characters. At least 50 to submit.'),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByText('Hope', { exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await step(page, 'Thank you for sharing your story');
    expect((await me.stories())[0].status).toBe('pending');
  });

  // Themes plan v3 (mockup 2): each category's highlighted themes first; "More themes" unfolds
  // the rest in place, in their own category (Joel, 2026-11-01), with a search; a chosen theme
  // stays in view when folded; the count is the admin's, checked at submit; a theme deleted
  // while someone is choosing asks them to choose again.
  test('choosing themes: highlighted first, More themes unfolds in place with a search, the admin’s count, and a deleted theme asks to choose again (REQ-SHR-011)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, {
      ...SIGNED_UP,
      settings: { themesMin: 2, themesMax: 3 },
    });
    await toWrite(page);
    await page.getByLabel('Title').fill('Choosing themes');
    await page.getByLabel('Your story').fill(TEXT);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Add some details');
    const themes = page.getByRole('group', {
      name: 'Which themes fit your story?',
    });
    await expect(themes).toContainText('Choose 2–3 themes.');
    await expect(themes.getByRole('heading', { level: 3 })).toHaveText([
      'Feelings',
      'Topics',
    ]);
    await expect(themes.getByRole('checkbox', { name: 'Doubt' })).toHaveCount(
      0,
    );
    await themes.getByText('Hope', { exact: true }).click();
    // One is too few: said before the review step.
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(
      page.getByText('Choose 2–3 themes.', { exact: true }),
    ).toBeVisible();

    await themes.getByRole('button', { name: 'More themes' }).click();
    const headings = themes.getByRole('heading', { level: 3 });
    // Each category once, its hidden themes inside its own row.
    await expect(headings).toHaveText(['Feelings', 'Journeys', 'Topics']);
    await expect(
      themes
        .getByRole('list', { name: 'Journeys' })
        .getByRole('checkbox', { name: 'Doubt' }),
    ).toHaveCount(1);
    await themes.getByRole('searchbox', { name: 'Search themes' }).fill('DOU');
    await expect(
      themes.getByRole('checkbox', { name: 'Addiction' }),
    ).toHaveCount(0);
    // Hope is chosen, so it stays in view whatever the search says.
    await expect(headings).toHaveText(['Feelings', 'Journeys']);
    await expect(themes.getByRole('checkbox', { name: 'Hope' })).toBeChecked();
    await themes.getByText('Doubt', { exact: true }).click();
    // Ticked while open, so un-ticking it under a search it doesn't match leaves it where it is,
    // with the keyboard focus, until the list folds or unfolds (Joel, 2026-11-01).
    await themes.getByRole('searchbox', { name: 'Search themes' }).fill('hope');
    const doubt = themes.getByRole('checkbox', { name: 'Doubt' });
    await doubt.focus();
    await page.keyboard.press('Space');
    await expect(doubt).not.toBeChecked();
    await expect(doubt).toBeFocused();
    await expect(headings).toHaveText(['Feelings', 'Journeys']);
    await page.keyboard.press('Space');
    await expect(doubt).toBeChecked();
    await expectNoHorizontalOverflow(page);
    await themes.getByRole('button', { name: 'Fewer themes' }).click();
    // Chosen, so still in view with the highlighted ones.
    await expect(themes.getByRole('checkbox', { name: 'Doubt' })).toBeChecked();
    await expect(themes).toContainText('2 of 3 chosen.');
    await saved(page);

    // An admin deletes Doubt before the person submits: it comes off the draft, whose version
    // moves on, so the submission is stale. The story's themes changed, so the page asks to
    // reload (REQ-SAV-001) and says why.
    await me.deleteTheme('doubt');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Review and submit');
    await page.getByRole('button', { name: 'Submit for review' }).click();
    const alert = page.getByRole('main').getByRole('alert');
    await expect(
      alert.filter({ hasText: 'Themes have changed, please choose again' }),
    ).toBeVisible();
    const reload = alert.filter({
      hasText: 'Reload to see the latest version',
    });
    await expect(reload).toBeVisible();
    await reload.getByRole('button', { name: 'Reload' }).click();
    await expect(reload).toHaveCount(0);
    await page.getByRole('button', { name: 'Choose themes' }).click();
    await step(page, 'Add some details');
    await themes.getByRole('button', { name: 'More themes' }).click();
    await expect(themes.getByRole('checkbox', { name: 'Doubt' })).toHaveCount(
      0,
    );
    // What the story has now, without the deleted theme.
    const [now] = await me.stories();
    expect(now.status).toBe('editing');
    expect(now.themes.map((t) => t.id)).not.toContain('doubt');
  });

  test('a draft resumes after a reload, and the drafts list offers it', async ({
    page,
    request,
  }) => {
    await person(page, request, SIGNED_UP);
    await toWrite(page);
    await page.getByLabel('Title').fill('Still writing');
    await page.getByLabel('Your story').fill(TEXT);
    await saved(page);
    await page.reload();
    await expect(
      page.getByRole('heading', { level: 2, name: 'Write your story' }),
    ).toBeVisible();
    await expect(page.getByLabel('Your story')).toHaveValue(TEXT);

    await page.goto(SHARE);
    await page
      .getByRole('button', { name: 'Continue “Still writing”' })
      .click();
    await step(page, 'Write your story');
    await expect(page.getByLabel('Title')).toHaveValue('Still writing');
  });

  /** Keeps every heading the page shows from its load on, however briefly, in `window.shown`. */
  const recordHeadings = (page: Page) =>
    page.addInitScript(() => {
      const shown = ((window as unknown as { shown: string[] }).shown = []);
      new MutationObserver(() => {
        for (const h of document.querySelectorAll('main h2'))
          if (h.checkVisibility()) shown.push(h.textContent as never);
      }).observe(document, {
        subtree: true,
        childList: true,
        attributes: true,
      });
    });

  for (const how of ['Back', 'a reload', 'Continue in My submissions'] as const)
    test(`opening a draft by ${how} shows “Loading…” until it is ready, never the first step on the way (REQ-SHR-171)`, async ({
      page,
      request,
    }) => {
      await person(page, request, SIGNED_UP);
      await recordHeadings(page);
      await toWrite(page);
      await field(page, 'Title').fill('Still writing');
      await field(page, 'Your story').fill(TEXT);
      await saved(page);
      if (how === 'Back') {
        await headerLink(page, 'About');
        await expect(page).toHaveURL(/\/about$/);
      } else if (how === 'Continue in My submissions') {
        await page.getByRole('button', { name: 'Save Draft and Exit' }).click();
        await expect(
          page.getByRole('heading', { name: 'My submissions' }),
        ).toBeVisible();
      }
      await page.evaluate(() => {
        (window as unknown as { shown: string[] }).shown.length = 0;
      });

      // The draft's own read waits: everything else the page needs has been answered by then.
      let release = () => undefined as void;
      const held = new Promise<void>((r) => (release = r));
      let asked = false;
      await page.route(
        `${STUB_USER_URL}/v1/account/stories/*`,
        async (route) => {
          asked = true;
          await held;
          return route.fallback();
        },
      );
      if (how === 'Back') await page.goBack();
      else if (how === 'a reload') await page.reload();
      else await page.getByRole('link', { name: /^Continue/ }).click();
      await expect.poll(() => asked).toBe(true);
      await expect(page.getByRole('main').getByText('Loading…')).toBeVisible();
      release();
      await expect(
        page.getByRole('heading', { level: 2, name: 'Write your story' }),
      ).toBeVisible();
      await expect(field(page, 'Title')).toHaveValue('Still writing');
      expect(
        await page.evaluate(
          () => (window as unknown as { shown: string[] }).shown,
        ),
      ).not.toContain('How would you like to share?');
    });

  // Codex review of #583: Back while the draft's last save is on its way. The page then reads the
  // draft twice, and what it reads again meanwhile was dropped.
  test.describe('going back to a draft whose last save is then refused, before the draft is read (REQ-SHR-171)', () => {
    /**
     * Back on the page with the save waiting and everything but the draft read. `refuse` answers
     * the save; the draft's own reads wait for `open`, and answer as `read` changes them.
     */
    async function backWhileSaving(
      page: Page,
      read: (story: object) => object = (story) => story,
    ) {
      await toWrite(page);
      await field(page, 'Title').fill('Still writing');
      await field(page, 'Your story').fill(TEXT);
      await saved(page);

      let reached = () => undefined as void;
      const saving = new Promise<void>((r) => (reached = r));
      let refuse = (_: ReturnType<typeof problem>) => undefined as void;
      const refusal = new Promise<ReturnType<typeof problem>>(
        (r) => (refuse = r),
      );
      let first = true;
      await page.route(`${STUB_USER_URL}/v1/stories/*`, async (route) => {
        if (route.request().method() !== 'PATCH' || !first)
          return route.fallback();
        first = false;
        reached();
        return route.fulfill(await refusal);
      });
      await field(page, 'Title').fill('Still writing it');
      await saving;
      await headerLink(page, 'About');
      await expect(page).toHaveURL(/\/about$/);

      let open = () => undefined as void;
      const opened = new Promise<void>((r) => (open = r));
      await page.route(
        `${STUB_USER_URL}/v1/account/stories/*`,
        async (route) => {
          await opened;
          const response = await route.fetch();
          return route.fulfill({
            response,
            json: read((await response.json()) as object),
          });
        },
      );
      // The page asks for its account, limits, themes and drafts together: once the themes are
      // asked for and nothing but the draft's own reads is unanswered, it has all of them.
      const waiting = new Set<unknown>();
      let asked = false;
      const own = `${STUB_USER_URL}/v1/account/stories/`;
      page.on('request', (r) => {
        if (!r.url().startsWith(STUB_USER_URL) || r.url().startsWith(own))
          return;
        if (r.method() !== 'GET') return;
        waiting.add(r);
        asked ||= r.url().endsWith('/v1/themes');
      });
      page.on('requestfinished', (r) => waiting.delete(r));
      page.on('requestfailed', (r) => waiting.delete(r));
      await page.goBack();
      await expect.poll(() => asked && waiting.size === 0).toBe(true);
      await expect(page.getByRole('main').getByText('Loading…')).toBeVisible();
      return { refuse, open };
    }

    test('a theme deleted meanwhile is not offered', async ({
      page,
      request,
    }) => {
      await person(page, request, SIGNED_UP);
      const { refuse, open } = await backWhileSaving(page);
      await page.route(`${STUB_USER_URL}/v1/themes`, async (route) => {
        const response = await route.fetch();
        const body = await response.text();
        return route.fulfill({
          response,
          body: body.replaceAll('Hope', 'Joy'),
        });
      });
      const again = page.waitForResponse(`${STUB_USER_URL}/v1/themes`);
      refuse(
        problem(
          400,
          'themes_changed',
          'Themes have changed, please choose again',
        ),
      );
      await (await again).finished();
      await expect(page.getByRole('main').getByText('Loading…')).toBeVisible();
      open();

      await expect(
        page.getByRole('heading', { level: 2, name: 'Write your story' }),
      ).toBeVisible();
      await expect(field(page, 'Title')).toHaveValue('Still writing it');
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      const themes = page.getByRole('group', {
        name: 'Which themes fit your story?',
      });
      await expect(themes.getByText('Joy', { exact: true })).toBeVisible();
      await expect(themes.getByText('Hope', { exact: true })).toHaveCount(0);
    });

    for (const [text, code, older, box] of [
      [
        'testimony consent',
        'testimony_consent_required',
        { testimony: 1 },
        /I agree to version 3 of the testimony consent/,
      ],
      [
        'sharing principles',
        'sharing_principles_required',
        { principles: 0 },
        /I have read and will follow version 1 of the sharing principles/,
      ],
    ] as const)
      test(`a newer version of the ${text} is asked for first, then the draft opens with its words (REQ-CON-024)`, async ({
        page,
        request,
      }) => {
        const me = await person(page, request, SIGNED_UP);
        const { refuse, open } = await backWhileSaving(page);
        await me.agreements(older);
        const again = page.waitForResponse(`${STUB_USER_URL}/v1/account`);
        refuse(problem(403, code, 'Forbidden'));
        await (await again).finished();
        open();

        await expect(
          page.getByRole('heading', {
            level: 2,
            name: new RegExp(`^Our ${text} ha(s|ve) changed$`),
          }),
        ).toBeVisible();
        await tick(page, box);
        await page
          .getByRole('button', { name: 'Continue', exact: true })
          .click();
        await step(page, 'Write your story');
        await expect(field(page, 'Title')).toHaveValue('Still writing it');
        await saved(page);
        expect((await me.stories())[0].title).toBe('Still writing it');
      });

    test('sent for review elsewhere meanwhile: “Thank you”, never the editor', async ({
      page,
      request,
    }) => {
      await person(page, request, SIGNED_UP);
      await recordHeadings(page);
      const { refuse, open } = await backWhileSaving(page, (story) => ({
        ...story,
        status: 'pending',
      }));
      await page.evaluate(() => {
        (window as unknown as { shown: string[] }).shown.length = 0;
      });
      refuse(problem(409, 'story_locked', 'Locked'));
      await expect(page.getByRole('main').getByText('Loading…')).toBeVisible();
      open();
      await expect(
        page.getByRole('heading', { level: 2, name: /^Thank you/ }),
      ).toBeVisible();
      const shown = await page.evaluate(
        () => (window as unknown as { shown: string[] }).shown,
      );
      expect([...new Set(shown)]).toEqual(['Thank you for sharing your story']);
    });
  });

  test('a draft changed in another tab: the save is refused, nothing is merged or overwritten, and Reload shows the latest (REQ-SAV-001)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    await field(page, 'Title').fill('Mine');
    await field(page, 'Your story').fill(TEXT);
    await saved(page);
    await expect(page).toHaveURL(/\/share\?draft=/);

    // The same draft in a second tab (the person's session is in this browser's storage).
    const other = await page.context().newPage();
    await other.goto(page.url());
    await expect(
      other.getByRole('heading', { level: 2, name: 'Write your story' }),
    ).toBeVisible();
    await other.getByLabel('Title').fill('Other tab');
    await other.getByLabel('Your story').fill(`${TEXT} Theirs.`);
    await saved(other);

    // This tab's next save is refused: it asks to reload and keeps its text on screen.
    await field(page, 'Your story').fill(`${TEXT} Mine.`);
    const alert = page.getByRole('main').getByRole('alert');
    await expect(alert).toContainText(
      'This story was changed in another tab or window. Reload to see the latest version.',
    );
    await expect(alert.getByRole('button')).toHaveText(['Reload']);
    await expect(field(page, 'Your story')).toHaveValue(`${TEXT} Mine.`);
    expect((await me.stories())[0]).toMatchObject({
      title: 'Other tab',
      body: `${TEXT} Theirs.`,
    });

    // Reload: the other tab's version, whole; this tab's change is never merged into it.
    await alert.getByRole('button', { name: 'Reload' }).click();
    await expect(alert).toHaveCount(0);
    await expect(field(page, 'Title')).toHaveValue('Other tab');
    await expect(field(page, 'Your story')).toHaveValue(`${TEXT} Theirs.`);

    // Autosave carries on from the latest version.
    await field(page, 'Your story').fill(`${TEXT} After reloading.`);
    await saved(page);
    expect((await me.stories())[0]).toMatchObject({
      title: 'Other tab',
      body: `${TEXT} After reloading.`,
    });
  });

  test('Reload after a refused save shows the latest version and keeps this tab’s unsaved words to copy or discard, through reloads, never sent (REQ-SAV-001, REQ-SAV-006)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await fakeClipboard(page);
    await refusedSave(page, me);

    // The newer version wins: this tab's words are on the server nowhere.
    await askedToReload(page).getByRole('button', { name: 'Reload' }).click();
    await expect(askedToReload(page)).toHaveCount(0);
    await expect(field(page, 'Title')).toHaveValue('From my phone');
    await expect(field(page, 'Your story')).toHaveValue(`${TEXT} Theirs.`);
    const panel = unsavedPanel(page);
    await expect(panel).toContainText(
      'Your story was changed somewhere else, so these words weren’t saved.',
    );
    await expect(panel).not.toContainText('this tab');
    await expect(panel).toContainText('My new title');
    await expect(panel).toContainText(`${TEXT} Mine.`);
    await expect(panel.getByRole('alert')).toHaveCount(0);
    // Named apart from the editor's fields, for screen readers too: one "Title" field on the page.
    await expect(
      panel.getByRole('region', { name: 'Your unsaved title' }),
    ).toHaveText('My new title');
    await expect(
      panel.getByRole('region', { name: 'Your unsaved story' }),
    ).toHaveText(`${TEXT} Mine.`);
    await expect(page.getByLabel('Title', { exact: true })).toHaveCount(1);

    await panel.getByRole('button', { name: 'Copy Title' }).click();
    await expect(
      panel.getByRole('button', { name: 'Copied Title' }),
    ).toBeVisible();
    expect(await copied(page)).toBe('My new title');
    await panel.getByRole('button', { name: 'Copy Your story' }).click();
    expect(await copied(page)).toBe(`${TEXT} Mine.`);

    // Typing goes on from the latest version; the panel's words are never sent with it.
    await field(page, 'Your story').fill(`${TEXT} Pasted by hand.`);
    await saved(page);
    expect((await me.stories())[0]).toMatchObject({
      title: 'From my phone',
      body: `${TEXT} Pasted by hand.`,
    });

    // The panel stays through a reload of the tab, until Discard.
    await page.reload();
    await expect(
      page.getByRole('heading', { level: 2, name: 'Write your story' }),
    ).toBeVisible();
    await expect(unsavedPanel(page)).toContainText('My new title');
    await unsavedPanel(page).getByRole('button', { name: 'Discard' }).click();
    await expect(unsavedPanel(page)).toHaveCount(0);
    await page.reload();
    await expect(
      page.getByRole('heading', { level: 2, name: 'Write your story' }),
    ).toBeVisible();
    await expect(field(page, 'Your story')).toHaveValue(
      `${TEXT} Pasted by hand.`,
    );
    await expect(unsavedPanel(page)).toHaveCount(0);
    expect((await me.stories())[0]).toMatchObject({
      title: 'From my phone',
      body: `${TEXT} Pasted by hand.`,
    });
  });

  test('“Your unsaved changes” stays through the steps and goes once the story is sent, from this tab too (REQ-SAV-006)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await refusedSave(page, me);
    await askedToReload(page).getByRole('button', { name: 'Reload' }).click();
    await expect(unsavedPanel(page)).toContainText('My new title');

    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Add some details');
    await page.getByText('Healing', { exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Review and submit');
    await expect(unsavedPanel(page)).toContainText('My new title');
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await step(page, 'Thank you for sharing your story');
    await expect(unsavedPanel(page)).toHaveCount(0);
    expect(await me.stories()).toMatchObject([
      { status: 'pending', title: 'From my phone', body: `${TEXT} Theirs.` },
    ]);
    // Nothing of them is left in this tab.
    expect(
      await page.evaluate(() =>
        Object.keys(window.sessionStorage).filter((k) => k.includes(':kept:')),
      ),
    ).toEqual([]);
    // Sent: closing the page asks nothing.
    expect(await closeAsks(page)).toBeNull();
  });

  test('a draft whose save got no answer while offline saves by itself once back online, with no press (REQ-SAV-007)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    await field(page, 'Title').fill('Mine');
    await field(page, 'Your story').fill(TEXT);
    await saved(page);

    await page.context().setOffline(true);
    await field(page, 'Your story').fill(`${TEXT} Written offline.`);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'offline',
    );
    expect((await me.stories())[0].body).toBe(TEXT);

    await page.context().setOffline(false);
    await saved(page);
    expect((await me.stories())[0].body).toBe(`${TEXT} Written offline.`);
  });

  test('offline while the story changed on another device: back online, the save is refused, and Reload keeps the words typed offline (REQ-SAV-007, REQ-SAV-006)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    await field(page, 'Title').fill('Mine');
    await field(page, 'Your story').fill(TEXT);
    await saved(page);
    const [story] = await me.stories();

    await page.context().setOffline(true);
    await field(page, 'Your story').fill(`${TEXT} Written offline.`);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'offline',
    );
    await me.editElsewhere(story.id, story.version, {
      body: `${TEXT} From my phone.`,
    });

    await page.context().setOffline(false);
    await expect(askedToReload(page)).toBeVisible();
    expect((await me.stories())[0].body).toBe(`${TEXT} From my phone.`);
    await askedToReload(page).getByRole('button', { name: 'Reload' }).click();
    await expect(field(page, 'Your story')).toHaveValue(
      `${TEXT} From my phone.`,
    );
    await expect(unsavedPanel(page)).toContainText(`${TEXT} Written offline.`);
    // The title was never changed here, so only the story's text is kept.
    await expect(
      unsavedPanel(page).getByRole('button', { name: /^Copy/ }),
    ).toHaveCount(1);
  });

  test('a version moved on only by a background write: typing saves without asking (KC-24, REQ-SAV-001)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    await page.getByLabel('Title').fill('Mine');
    await page.getByLabel('Your story').fill(TEXT);
    await saved(page);
    const [before] = await me.stories();

    // e.g. the video finishing processing: nothing the person wrote or chose changed.
    await me.processed(before.id);
    await page.getByLabel('Your story').fill(`${TEXT} More.`);
    await saved(page);
    await expect(
      page.getByRole('main').getByRole('alert').filter({ hasText: 'Reload' }),
    ).toHaveCount(0);
    const [after] = await me.stories();
    expect(after.body).toBe(`${TEXT} More.`);
    expect(after.version).toBe(before.version + 2);
  });

  test('a create whose answer is lost is recovered, and later typing is saved to the same draft (Codex #118, 3; REQ-SAV-003)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    // The first create reaches api-user and is stored; its answer never arrives.
    let dropped = false;
    await page.route(`${STUB_USER_URL}/v1/stories`, async (route) => {
      if (route.request().method() !== 'POST' || dropped)
        return route.fallback();
      dropped = true;
      await route.fetch();
      return route.abort('connectionreset');
    });
    await page.getByLabel('Title').fill('Lost answer');
    await page.getByLabel('Your story').fill(TEXT);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'offline',
    );
    expect(await me.stories()).toHaveLength(1);

    // Typing on: the retry replays the same create (same key, same body), then saves the rest.
    await page.getByLabel('Your story').fill(`${TEXT} More.`);
    await saved(page);
    const stories = await me.stories();
    expect(stories).toHaveLength(1);
    expect(stories[0]).toMatchObject({
      title: 'Lost answer',
      body: `${TEXT} More.`,
    });
    await expect(page).toHaveURL(new RegExp(`draft=${stories[0].id}`));
  });

  test('a create answered 201 with no body is recovered the same way: the retry replays it and finds the draft (Codex #118 round 4; REQ-SAV-003)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    // The first create is stored; its 201 arrives with an empty body, so it says nothing of the draft.
    let emptied = false;
    await page.route(`${STUB_USER_URL}/v1/stories`, async (route) => {
      if (route.request().method() !== 'POST' || emptied)
        return route.fallback();
      emptied = true;
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      return route.fulfill({ response, body: '' });
    });
    await page.getByLabel('Title').fill('Empty answer');
    await page.getByLabel('Your story').fill(TEXT);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'offline',
    );
    expect(await me.stories()).toHaveLength(1);

    await page.getByLabel('Your story').fill(`${TEXT} More.`);
    await saved(page);
    const stories = await me.stories();
    expect(stories).toHaveLength(1);
    expect(stories[0]).toMatchObject({
      title: 'Empty answer',
      body: `${TEXT} More.`,
    });
    await expect(page).toHaveURL(new RegExp(`draft=${stories[0].id}`));
  });

  test('api-user down: a clear message, and the text is kept until it’s back (REQ-SHR-027, REQ-SHR-034)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    await page.route(`${STUB_USER_URL}/v1/stories**`, (route) =>
      route.abort('connectionrefused'),
    );
    await page.getByLabel('Title').fill('Offline');
    await page.getByLabel('Your story').fill(TEXT);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'offline',
    );
    await expect(page.locator('[data-save-state]')).toContainText(
      'Not saved yet. We’ll try again shortly.',
    );
    await expect(page.locator('[data-save-state]')).not.toContainText(
      'this device',
    );
    // A reload while it's down keeps the text (this tab's storage).
    await page.reload();
    await page.getByRole('button', { name: 'Write my story' }).click();
    await page.getByRole('button', { name: 'Start writing' }).click();
    await expect(page.getByLabel('Your story')).toHaveValue(TEXT);
    expect(await me.stories()).toEqual([]);

    await page.unroute(`${STUB_USER_URL}/v1/stories**`);
    await page.getByLabel('Your story').fill(`${TEXT}!`);
    await saved(page);
    expect((await me.stories())[0]).toMatchObject({ title: 'Offline' });
  });

  test('offline while writing: the offline line shows, the save status says it will save when back online, nothing is greyed out, and it saves by itself once back (REQ-ERR-046, REQ-ERR-047, REQ-SAV-007)', async ({
    context,
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    const line = page.locator('[data-offline-line]');
    await expect(line).toBeEmpty();
    await context.setOffline(true);
    await expect(line).toHaveText('You’re offline.');
    await page.getByLabel('Title').fill('Offline');
    await page.getByLabel('Your story').fill(TEXT);
    const status = page.locator('[data-save-state]');
    await expect(status).toHaveAttribute('data-save-state', 'offline');
    await expect(status).toContainText(
      'Not saved yet. It will save when you’re back online.',
    );
    // Buttons stay as they are: nothing is greyed out because the browser is offline.
    await expect(
      page.getByRole('button', { name: 'Continue', exact: true }),
    ).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Back' })).toBeEnabled();
    await expectNoHorizontalOverflow(page);
    expect(await me.stories()).toEqual([]);

    // Back online, the kept story is sent with no press (REQ-SAV-007, DH1 B).
    await context.setOffline(false);
    await expect(line).toBeEmpty();
    await saved(page);
    expect((await me.stories())[0]).toMatchObject({ title: 'Offline' });
  });

  // Our server gives no answer, or says it is restarting, while the browser never goes offline:
  // no "online" event comes, so the page tries again by itself. The waits run on the page's clock.
  test.describe('a save that fails while the browser stays online', () => {
    const SHORTLY = 'Not saved yet. We’ll try again shortly.';
    const LATER = `${TEXT} Not sent yet.`;
    const status = (page: Page) => page.locator('[data-save-state]');
    const tryAgain = (page: Page) =>
      page.getByRole('button', { name: 'Try again', exact: true });

    /** The saves of a `method`: `sent` is the caller's to count, `ended` steps on with each end. */
    function counted(page: Page, method: 'POST' | 'PATCH') {
      const saves = { sent: 0, ended: 0 };
      const end = (request: Request) => {
        if (
          request.method() === method &&
          request.url().startsWith(`${STUB_USER_URL}/v1/stories`)
        )
          saves.ended++;
      };
      page.on('requestfailed', end);
      page.on('requestfinished', end);
      return saves;
    }

    /** Counts the saves sent; each gets `answer`, or reaches the stub once `up` is called. */
    async function savesFail(
      page: Page,
      answer: (route: Route) => Promise<unknown> = (route) =>
        route.abort('connectionrefused'),
    ) {
      const saves = Object.assign(counted(page, 'PATCH'), {
        down: true,
        up: () => {
          saves.down = false;
        },
      });
      await page.route(`${STUB_USER_URL}/v1/stories/**`, (route) => {
        if (route.request().method() !== 'PATCH') return route.fallback();
        saves.sent++;
        return saves.down ? answer(route) : route.fallback();
      });
      return saves;
    }

    const HALF_A_MINUTE = 30_000;
    const TWO_MINUTES = 120_000;
    /**
     * On a stopped clock: nothing is sent until `wait` (ms) after the last failed try, and the next
     * try is then.
     */
    async function nextTry(
      page: Page,
      saves: { sent: number; ended: number },
      wait: number,
    ) {
      const before = saves.sent;
      await expect.poll(() => saves.ended).toBe(before);
      await caughtUp(page);
      await page.clock.fastForward(wait - 1);
      await caughtUp(page);
      expect(saves.sent).toBe(before);
      await page.clock.fastForward(1);
      await expect.poll(() => saves.sent).toBe(before + 1);
    }

    /** Half an hour goes by, and still only `sent` saves were ever sent. */
    async function nothingMore(
      page: Page,
      saves: { sent: number },
      sent: number,
    ) {
      await caughtUp(page);
      await page.clock.fastForward('30:00');
      await caughtUp(page);
      expect(saves.sent).toBe(sent);
    }

    /** `text` typed as the story's words, and the pause after typing over, on a stopped clock. */
    async function write(page: Page, text: string) {
      await field(page, 'Your story').fill(text);
      await page.clock.fastForward(1_200);
    }

    /** “Mine” saved on the writing step, on a clock only the test moves from then. */
    async function mineSaved(page: Page, request: APIRequestContext) {
      const me = await person(page, request, SIGNED_UP);
      await page.clock.install();
      await toWrite(page);
      await field(page, 'Title').fill('Mine');
      await field(page, 'Your story').fill(TEXT);
      await saved(page);
      await stopClock(page);
      return me;
    }
    const bodyIs = (me: Awaited<ReturnType<typeof person>>, body: string) =>
      expect.poll(async () => (await me.stories())[0].body).toBe(body);

    test('it is sent again by itself after 30 seconds, and saves once our server answers (REQ-SAV-009, REQ-ERR-050)', async ({
      page,
      request,
    }) => {
      const me = await mineSaved(page, request);
      const saves = await savesFail(page);
      await write(page, LATER);
      await saysOffline(page);
      await expect(status(page)).toHaveText(`${NO_ANSWER} ${SHORTLY}`);
      await expect(tryAgain(page)).toHaveCount(0);
      await expectNoHorizontalOverflow(page);
      saves.up();
      await nextTry(page, saves, HALF_A_MINUTE);
      await saved(page);
      await bodyIs(me, LATER);
      expect(saves.sent).toBe(2);
      expect(await closeAsks(page)).toBeNull();
    });

    test('it is sent three times in all, then “Not saved yet.” stays with “Try again”, which starts three more; typing does too (REQ-SAV-009, REQ-SAV-010, REQ-ERR-033, REQ-ERR-049, REQ-ERR-050)', async ({
      page,
      request,
    }) => {
      const me = await mineSaved(page, request);
      const saves = await savesFail(page);
      /** From a first try just failed to the third, and none after it. */
      const threeTries = async (before: number) => {
        await expect.poll(() => saves.sent).toBe(before + 1);
        await expect(status(page)).toHaveText(`${NO_ANSWER} ${SHORTLY}`);
        await nextTry(page, saves, HALF_A_MINUTE);
        await expect(status(page)).toHaveText(`${NO_ANSWER} ${SHORTLY}`);
        await nextTry(page, saves, TWO_MINUTES);
        await expect(status(page)).toHaveText(`${NO_ANSWER} Not saved yet.`);
        await expect(tryAgain(page)).toBeVisible();
        await nothingMore(page, saves, before + 3);
      };
      await write(page, LATER);
      await threeTries(0);
      await expectNoHorizontalOverflow(page);
      await expectTarget(page, tryAgain(page));
      await tryAgain(page).click();
      await threeTries(3);
      await write(page, `${LATER} More.`);
      await threeTries(6);

      saves.up();
      await tryAgain(page).click();
      await saved(page);
      await bodyIs(me, `${LATER} More.`);
      expect(saves.sent).toBe(10);
    });

    test('while the database restarts, the save says it is tried again beside the restart message, and saves by itself (REQ-SAV-009, REQ-ERR-020, REQ-ERR-025, REQ-ERR-050)', async ({
      page,
      request,
    }) => {
      const me = await mineSaved(page, request);
      const saves = await savesFail(page, (route) =>
        route.fulfill({
          status: 503,
          contentType: 'application/problem+json',
          headers: { 'access-control-allow-origin': '*' },
          body: JSON.stringify({
            type: 'about:blank',
            title: 'Restarting',
            status: 503,
            code: 'service_restarting',
            retryAfterSeconds: 120,
          }),
        }),
      );
      await write(page, LATER);
      await expect(status(page)).toHaveText(
        `Something went wrong. Please try again later. ${SHORTLY}`,
      );
      await expect(
        page.getByText('Our compute is currently restarting.'),
      ).toBeVisible();
      saves.up();
      await nextTry(page, saves, HALF_A_MINUTE);
      await saved(page);
      await bodyIs(me, LATER);
      expect(saves.sent).toBe(2);
    });

    test('a save refused because the story changed elsewhere is never sent again by itself (REQ-ERR-038, REQ-SAV-001, REQ-SAV-009)', async ({
      page,
      request,
    }) => {
      const me = await mineSaved(page, request);
      const [story] = await me.stories();
      await me.editElsewhere(story.id, story.version, { body: 'Theirs.' });
      const saves = await savesFail(page, (route) => route.fallback());
      await write(page, LATER);
      await expect(askedToReload(page)).toBeVisible();
      await nothingMore(page, saves, 1);
      // Nor when the person moves to another page.
      await headerLink(page, 'About');
      await expect(page).toHaveURL(/\/about$/);
      await nothingMore(page, saves, 1);
      await bodyIs(me, 'Theirs.');
    });

    test('a save refused until newer terms are agreed to is never sent again by itself (REQ-ERR-038, REQ-SAV-009)', async ({
      page,
      request,
    }) => {
      const me = await mineSaved(page, request);
      const saves = await savesFail(page, (route) => route.fallback());
      await me.agreements({ terms: 1 });
      await write(page, LATER);
      await expect(page).toHaveURL(/\/consent\/terms\?redirect_url=/);
      await expect(
        page.getByRole('heading', { name: 'Our terms of use have changed' }),
      ).toBeVisible();
      await nothingMore(page, saves, 1);
    });

    /** The browser says it is back online. */
    const online = async (page: Page) => {
      await page.context().setOffline(true);
      await page.context().setOffline(false);
    };

    /** “Mine” with `LATER` typed and refused until newer terms are agreed to: on the terms’ page. */
    async function termsRefused(page: Page, request: APIRequestContext) {
      const me = await mineSaved(page, request);
      const saves = await savesFail(page, (route) => route.fallback());
      await me.agreements({ terms: 1 });
      await write(page, LATER);
      await expect(page).toHaveURL(/\/consent\/terms\?redirect_url=/);
      expect(saves.sent).toBe(1);
      return { me, saves };
    }

    test('words refused until newer terms are agreed to aren’t sent by a page loaded in full or by being back online, and save once the person agrees (REQ-ERR-038, REQ-SAV-010)', async ({
      page,
      request,
    }) => {
      const { me, saves } = await termsRefused(page, request);
      const back = page.url();
      page.on('dialog', (d) => void d.accept());
      await page.clock.resume();
      // A page that may be read before agreeing: nobody is taken off it.
      await page.goto(`${WEB_SIGNED_IN_URL}/privacy`);
      await expect(accountButton(page)).toBeVisible();
      await nothingMore(page, saves, 1);
      await online(page);
      await nothingMore(page, saves, 1);

      await page.goto(back);
      await tick(page, /I agree to version 2 of the terms of use/);
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      await expect(page).toHaveURL(/\/share\?draft=/);
      await expect(field(page, 'Your story')).toHaveValue(LATER);
      await saved(page);
      await bodyIs(me, LATER);
      expect(saves.sent).toBe(2);
    });

    test('a story refused for the limit on open drafts isn’t sent again by a page loaded in full or by being back online; typing sends it (REQ-ERR-038, REQ-SAV-010)', async ({
      page,
      request,
    }) => {
      const me = await person(page, request, SIGNED_UP);
      await page.clock.install();
      await toWrite(page);
      const creates = { sent: 0, full: true };
      await page.route(`${STUB_USER_URL}/v1/stories`, (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        creates.sent++;
        if (!creates.full) return route.fallback();
        return route.fulfill({
          status: 409,
          contentType: 'application/problem+json',
          headers: { 'access-control-allow-origin': '*' },
          body: JSON.stringify({
            type: 'about:blank',
            title: 'Conflict',
            status: 409,
            code: 'draft_limit_reached',
            detail: 'You already have as many drafts open as you can.',
          }),
        });
      });
      await field(page, 'Title').fill('Mine');
      await field(page, 'Your story').fill(TEXT);
      await expect(status(page)).toHaveText(
        'You already have as many drafts open as you can.',
      );
      const before = creates.sent;
      page.on('dialog', (d) => void d.accept());
      await page.goto(`${WEB_SIGNED_IN_URL}/about`);
      await expect(accountButton(page)).toBeVisible();
      await nothingMore(page, creates, before);
      await online(page);
      await nothingMore(page, creates, before);

      await page.goto(SHARE);
      await page.getByRole('button', { name: 'Write my story' }).click();
      await page.getByRole('button', { name: 'Start writing' }).click();
      await expect(field(page, 'Your story')).toHaveValue(TEXT);
      creates.full = false;
      await field(page, 'Your story').fill(LATER);
      await saved(page);
      expect(await me.stories()).toMatchObject([
        { title: 'Mine', body: LATER },
      ]);
    });

    test('a save refused because the story was sent for review, with the check after it unanswered, isn’t sent again by itself; “Try saving again” is (REQ-ERR-038, REQ-SAV-009)', async ({
      page,
      request,
    }) => {
      const me = await mineSaved(page, request);
      const [{ id }] = await me.stories();
      const saves = await savesFail(page, (route) =>
        route.fulfill({
          status: 409,
          contentType: 'application/problem+json',
          headers: { 'access-control-allow-origin': '*' },
          body: JSON.stringify({
            type: 'about:blank',
            title: 'Conflict',
            status: 409,
            code: 'story_locked',
          }),
        }),
      );
      const read = `${STUB_USER_URL}/v1/account/stories/${id}`;
      await page.route(read, (route) => route.abort('connectionrefused'));
      await write(page, LATER);
      await expect(status(page)).toHaveAttribute('data-save-state', 'error');
      await expect(status(page)).not.toContainText('try again shortly');
      await nothingMore(page, saves, 1);
      await online(page);
      await nothingMore(page, saves, 1);
      await page.unroute(read);
      saves.up();
      await page.getByRole('button', { name: 'Try saving again' }).click();
      await saved(page);
      expect(saves.sent).toBe(2);
    });

    test('“Save Draft and Exit” that failed says so until the words are saved by themselves (REQ-SAV-009)', async ({
      page,
      request,
    }) => {
      await mineSaved(page, request);
      const saves = await savesFail(page);
      await write(page, LATER);
      await saysOffline(page);
      await page.getByRole('button', { name: 'Save Draft and Exit' }).click();
      const alert = page.getByRole('main').getByRole('alert');
      await expect(alert).toHaveText(
        'Your latest changes aren’t saved yet. Please try again.',
      );
      await expect(status(page)).toHaveText(`${NO_ANSWER} ${SHORTLY}`);
      saves.up();
      await nextTry(page, saves, TWO_MINUTES);
      await saved(page);
      await expect(alert).toHaveCount(0);
    });

    test('“Save Draft and Exit” refused because the story changed elsewhere asks to reload, never to try again (REQ-SAV-001)', async ({
      page,
      request,
    }) => {
      const me = await mineSaved(page, request);
      const saves = await savesFail(page);
      await write(page, LATER);
      await saysOffline(page);
      const [story] = await me.stories();
      await me.editElsewhere(story.id, story.version, { body: 'Theirs.' });
      saves.up();
      await page.getByRole('button', { name: 'Save Draft and Exit' }).click();
      await expect(askedToReload(page)).toBeVisible();
      await expect(
        page.getByRole('button', { name: 'Save Draft and Exit' }),
      ).toBeEnabled();
      await expect(page.getByRole('main').getByRole('alert')).toHaveCount(1);
      await bodyIs(me, 'Theirs.');
    });

    /** A story’s words with no title yet, so never sent, and the same tab duplicated. */
    async function duplicated(page: Page, request: APIRequestContext) {
      const me = await person(page, request, SIGNED_UP);
      await toWrite(page);
      await field(page, 'Your story').fill(TEXT);
      const kept = await page.evaluate(() => ({ ...window.sessionStorage }));
      const copy = await page.context().newPage();
      await copy.addInitScript((entries) => {
        if (window.sessionStorage.getItem('copied')) return;
        window.sessionStorage.setItem('copied', 'yes');
        for (const [key, value] of Object.entries(entries))
          window.sessionStorage.setItem(key, value);
      }, kept);
      await copy.goto(SHARE);
      await copy.getByRole('button', { name: 'Write my story' }).click();
      await copy.getByRole('button', { name: 'Start writing' }).click();
      await expect(field(copy, 'Your story')).toHaveValue(TEXT);
      return { me, copy };
    }

    test('a tab duplicated before the story’s first save: both copies save the same words as one draft (REQ-SAV-003)', async ({
      page,
      request,
    }) => {
      const { me, copy } = await duplicated(page, request);
      await field(page, 'Title').fill('Mine');
      await saved(page);
      await field(copy, 'Title').fill('Mine');
      await saved(copy);
      expect(await me.stories()).toMatchObject([{ title: 'Mine', body: TEXT }]);
      // The copy goes on with that same draft.
      await writeAndSave(copy, LATER);
      expect(await me.stories()).toMatchObject([
        { title: 'Mine', body: LATER },
      ]);
    });

    test('a tab duplicated before the story’s first save, each copy’s words then different: both are saved, as a draft each (REQ-SAV-003, REQ-SHR-034)', async ({
      page,
      request,
    }) => {
      const { me, copy } = await duplicated(page, request);
      await field(page, 'Title').fill('Mine');
      await saved(page);
      await field(copy, 'Title').fill('My other');
      await saved(copy);
      expect((await me.stories()).map((s) => s.title).sort()).toEqual([
        'Mine',
        'My other',
      ]);
      // Each goes on with its own.
      await writeAndSave(page, LATER);
      expect(
        (await me.stories()).find((s) => s.title === 'My other')?.body,
      ).toBe(TEXT);
      expect(await closeAsks(copy)).toBeNull();
    });

    test('on another page of the site, come to by a link, it goes on being tried: three times in all (REQ-SAV-009, REQ-ERR-033)', async ({
      page,
      request,
    }) => {
      const me = await mineSaved(page, request);
      const saves = await savesFail(page);
      await write(page, LATER);
      await saysOffline(page);
      await headerLink(page, 'About');
      await expect(page).toHaveURL(/\/about$/);
      expect(saves.sent).toBe(1);
      await nextTry(page, saves, HALF_A_MINUTE);
      saves.up();
      await nextTry(page, saves, TWO_MINUTES);
      await bodyIs(me, LATER);
      await expect.poll(() => unsavedLeft(page)).toBe(false);
      expect(saves.sent).toBe(3);
      expect(await closeAsks(page)).toBeNull();
    });

    test('a save still on its way when a link is pressed, then not answered, is tried again on the next page (REQ-SAV-009)', async ({
      page,
      request,
    }) => {
      const me = await mineSaved(page, request);
      let fail = () => undefined as void;
      const failing = new Promise<void>((r) => (fail = r));
      const saves = await savesFail(page, async (route) => {
        await failing;
        await route.abort('connectionrefused');
      });
      await write(page, LATER);
      await expect.poll(() => saves.sent).toBe(1);
      await headerLink(page, 'About');
      await expect(page).toHaveURL(/\/about$/);
      fail();
      await expect.poll(() => saves.ended).toBe(1);
      saves.up();
      await nextTry(page, saves, HALF_A_MINUTE);
      await bodyIs(me, LATER);
      expect(saves.sent).toBe(2);
    });

    test('words typed just before a link is pressed are sent from the next page (REQ-SAV-010)', async ({
      page,
      request,
    }) => {
      const me = await mineSaved(page, request);
      await field(page, 'Your story').fill(LATER);
      await headerLink(page, 'About');
      await expect(page).toHaveURL(/\/about$/);
      await page.clock.resume();
      await bodyIs(me, LATER);
      await expect.poll(() => unsavedLeft(page)).toBe(false);
    });

    test('a link the browser follows by loading the next page in full, with a save not answered yet: that page sends the words at once (REQ-SAV-010)', async ({
      page,
      request,
    }) => {
      const me = await mineSaved(page, request);
      // The first save never gets an answer.
      const saves = await savesFail(page, () => new Promise(() => undefined));
      await write(page, LATER);
      await expect.poll(() => saves.sent).toBe(1);
      saves.up();
      await page.clock.resume();
      // The next page's data can't be fetched, so the browser loads the page itself.
      await page.route(
        (url) => url.pathname === '/about',
        (route) =>
          route.request().isNavigationRequest()
            ? route.fallback()
            : route.abort('connectionrefused'),
      );
      page.on('dialog', (d) => void d.accept());
      const loaded = page.waitForEvent('load');
      await headerLink(page, 'About');
      await loaded;
      await expect(page).toHaveURL(/\/about$/);
      await bodyIs(me, LATER);
      await expect.poll(() => unsavedLeft(page)).toBe(false);
      expect(saves.sent).toBe(2);
    });

    test('moving inside the site after the last try sends nothing more: into the draft by Back, then to another page (REQ-SAV-010, REQ-ERR-033)', async ({
      page,
      request,
    }) => {
      await mineSaved(page, request);
      const saves = await savesFail(page);
      await write(page, LATER);
      await saysOffline(page);
      await nextTry(page, saves, HALF_A_MINUTE);
      await nextTry(page, saves, TWO_MINUTES);
      await expect(tryAgain(page)).toBeVisible();
      await headerLink(page, 'About');
      await expect(page).toHaveURL(/\/about$/);
      await page.goBack();
      await expect(page).toHaveURL(/\/share\?draft=/);
      await step(page, 'Write your story');
      await expect(field(page, 'Your story')).toHaveValue(LATER);
      await expect(status(page)).toHaveText(`${NO_ANSWER} Not saved yet.`);
      await expect(tryAgain(page)).toBeVisible();
      await headerLink(page, 'About');
      await expect(page).toHaveURL(/\/about$/);
      await nothingMore(page, saves, 3);
    });

    test('“Share my …” that stops the last try at 10 seconds leaves none: moving to another page sends nothing more (REQ-SHR-169, REQ-ERR-033, REQ-SAV-010)', async ({
      page,
      request,
    }) => {
      await mineSaved(page, request);
      // The first two get no answer at once; the third waits for one.
      const saves = await savesFail(page, (route) =>
        saves.sent < 3
          ? route.abort('connectionrefused')
          : new Promise(() => undefined),
      );
      await write(page, LATER);
      await saysOffline(page);
      await nextTry(page, saves, HALF_A_MINUTE);
      await expect.poll(() => saves.ended).toBe(2);
      await page.getByRole('button', { name: 'Back' }).click();
      await step(page, 'Prepare your story');
      await page.getByRole('button', { name: 'Back' }).click();
      await step(page, 'How would you like to share?');
      await page.getByRole('button', { name: 'Write my story' }).click();
      await expect.poll(() => saves.sent).toBe(3);
      await page.clock.fastForward(10_000);
      await step(page, 'Prepare your story');
      await expect(page.locator('[data-unsent]')).toBeVisible();
      await headerLink(page, 'About');
      await expect(page).toHaveURL(/\/about$/);
      await nothingMore(page, saves, 3);
    });

    /** “Mine” changed elsewhere, then typed in here: the save's refusal waits for `answer`. */
    async function refusedLater(page: Page, request: APIRequestContext) {
      const me = await mineSaved(page, request);
      const [{ id, version }] = await me.stories();
      await me.editElsewhere(id, version, { body: 'Theirs.' });
      let answer = () => undefined as void;
      const answered = new Promise<void>((r) => (answer = r));
      const saves = await savesFail(page, async (route) => {
        const response = await route.fetch();
        await answered;
        await route.fulfill({ response });
      });
      await write(page, LATER);
      await expect.poll(() => saves.sent).toBe(1);
      return { me, saves, answer, id };
    }
    /** Neither being back online, nor a page loaded in full, nor time sends the refused save again. */
    async function staysRefused(
      page: Page,
      { me, saves }: Awaited<ReturnType<typeof refusedLater>>,
    ) {
      await nothingMore(page, saves, 1);
      await online(page);
      await nothingMore(page, saves, 1);
      page.on('dialog', (d) => void d.accept());
      await page.clock.resume();
      await page.goto(`${WEB_SIGNED_IN_URL}/about`);
      await expect(accountButton(page)).toBeVisible();
      await nothingMore(page, saves, 1);
      await bodyIs(me, 'Theirs.');
    }

    test('a save refused as changed elsewhere, its answer come after the person left the page, is never sent again by itself (REQ-ERR-038, REQ-SAV-001)', async ({
      page,
      request,
    }) => {
      const refused = await refusedLater(page, request);
      await headerLink(page, 'About');
      await expect(page).toHaveURL(/\/about$/);
      refused.answer();
      await expect.poll(() => refused.saves.ended).toBe(1);
      await staysRefused(page, refused);
    });

    for (const check of ['answers', 'fails'] as const)
      test(`a save refused as changed elsewhere, whose check of what changed ${check} once a new story is open, is never sent again by itself (REQ-ERR-038, REQ-SAV-001)`, async ({
        page,
        request,
      }) => {
        const refused = await refusedLater(page, request);
        let read = () => undefined as void;
        const released = new Promise<void>((r) => (read = r));
        let reads = 0;
        let ended = 0;
        const story = `${STUB_USER_URL}/v1/account/stories/${refused.id}`;
        const end = (r: Request) => void (r.url() === story && ended++);
        page.on('requestfailed', end);
        page.on('requestfinished', end);
        await page.route(story, async (route) => {
          reads++;
          await released;
          return check === 'fails'
            ? route.abort('connectionrefused')
            : route.fallback();
        });
        refused.answer();
        await expect.poll(() => reads).toBe(1);
        await page.getByRole('button', { name: 'Back' }).click();
        await step(page, 'Prepare your story');
        await page.getByRole('button', { name: 'Back' }).click();
        await step(page, 'How would you like to share?');
        await page.getByRole('button', { name: 'Write my story' }).click();
        await page.clock.fastForward(10_000);
        await step(page, 'Prepare your story');
        read();
        await expect.poll(() => ended).toBe(1);
        await staysRefused(page, refused);
      });

    // Codex review of #585, round 3: the page reads the changed draft as it loads, and "Continue"
    // then let the next page save this tab's older title over the newer one.
    test('a draft changed elsewhere, loaded again and then opened by “Continue”, is never sent over the newer words when the person moves on (REQ-ERR-038, REQ-SAV-001)', async ({
      page,
      request,
    }) => {
      const me = await mineSaved(page, request);
      const [{ id, version }] = await me.stories();
      await me.editElsewhere(id, version, { title: 'Theirs' });
      const saves = await savesFail(page, (route) => route.fallback());
      await write(page, LATER);
      await expect(askedToReload(page)).toBeVisible();
      page.on('dialog', (d) => void d.accept());
      await page.clock.resume();
      await page.reload();
      await expect(askedToReload(page)).toBeVisible();
      await page.getByRole('button', { name: 'Back' }).click();
      await step(page, 'Prepare your story');
      await page.getByRole('button', { name: 'Back' }).click();
      await step(page, 'How would you like to share?');
      await page.getByRole('button', { name: /^Continue “/ }).click();
      await step(page, 'Write your story');
      await expect(askedToReload(page)).toBeVisible();
      await field(page, 'Your story').fill(`${LATER} More.`);
      await headerLink(page, 'About');
      await expect(page).toHaveURL(/\/about$/);
      await stopClock(page);
      await online(page);
      await nothingMore(page, saves, 1);
      expect((await me.stories())[0]).toMatchObject({
        title: 'Theirs',
        body: TEXT,
      });
    });

    test('the testimony consent asked for before a draft opens says that draft isn’t saved yet, with “Try again” (REQ-ERR-049)', async ({
      page,
      request,
    }) => {
      const me = await mineSaved(page, request);
      let fail = Promise.resolve();
      const saves = await savesFail(page, async (route) => {
        await fail;
        await route.abort('connectionrefused');
      });
      await write(page, LATER);
      await saysOffline(page);
      await me.agreements({ testimony: 1 });
      page.on('dialog', (d) => void d.accept());
      // The page's first save fails once its clock has stopped.
      let failNow = () => undefined as void;
      fail = new Promise((r) => (failNow = r));
      await page.clock.resume();
      await page.reload();
      await expect(
        page.getByRole('heading', {
          level: 2,
          name: 'Our testimony consent has changed',
        }),
      ).toBeVisible();
      await expect.poll(() => saves.sent).toBe(2);
      await stopClock(page);
      failNow();
      await nextTry(page, saves, HALF_A_MINUTE);
      await nextTry(page, saves, TWO_MINUTES);
      const notice = page.locator('[data-not-saved]');
      await expect(notice).toContainText('Not saved yet.');
      await expect(tryAgain(page)).toBeVisible();
    });

    test('a page loaded in full, then being back online, each start three new tries (REQ-SAV-010, REQ-ERR-033)', async ({
      page,
      request,
    }) => {
      await mineSaved(page, request);
      let fail = Promise.resolve();
      const saves = await savesFail(page, async (route) => {
        await fail;
        await route.abort('connectionrefused');
      });
      await write(page, LATER);
      await saysOffline(page);
      const twoMore = async (sent: number) => {
        await expect.poll(() => saves.sent).toBe(sent);
        await nextTry(page, saves, HALF_A_MINUTE);
        await nextTry(page, saves, TWO_MINUTES);
        await nothingMore(page, saves, sent + 2);
      };
      page.on('dialog', (d) => void d.accept());
      // The page's first save fails once its clock has stopped.
      let failNow = () => undefined as void;
      fail = new Promise((r) => (failNow = r));
      await page.clock.resume();
      await page.goto(`${WEB_SIGNED_IN_URL}/about`);
      await expect.poll(() => saves.sent).toBe(2);
      await stopClock(page);
      failNow();
      await twoMore(2);
      await online(page);
      await twoMore(5);
    });

    const start = (page: Page, name = 'Write my story') =>
      page.getByRole('button', { name, exact: true });

    test.describe('“Share my …” while a story never saved is being sent', () => {
      /**
       * “Mine”, typed while our server didn’t answer, on Share’s first step loaded anew: its
       * create has reached our server, and `end` lets the browser have the answer, or none.
       */
      async function sending(page: Page, request: APIRequestContext) {
        const me = await person(page, request, SIGNED_UP);
        await toWrite(page);
        const create = `${STUB_USER_URL}/v1/stories`;
        await page.route(create, (route) =>
          route.request().method() === 'POST'
            ? route.abort('connectionrefused')
            : route.fallback(),
        );
        await field(page, 'Title').fill('Mine');
        await field(page, 'Your story').fill(TEXT);
        await saysOffline(page);
        await page.unroute(create);
        let end = (_: 'answer' | 'none') => undefined as void;
        const ended = new Promise<'answer' | 'none'>((r) => (end = r));
        const creates = { sent: 0 };
        await page.route(create, async (route) => {
          if (route.request().method() !== 'POST') return route.fallback();
          creates.sent++;
          if (creates.sent > 1) return route.fallback();
          const response = await route.fetch();
          return (await ended) === 'answer'
            ? route.fulfill({ response })
            : route.abort('connectionreset');
        });
        page.on('dialog', (d) => void d.accept());
        await page.clock.install();
        await page.goto(SHARE);
        await expect(start(page)).toBeEnabled();
        await expect.poll(() => creates.sent).toBe(1);
        return { me, creates, end };
      }
      const onlyMine = async (me: Awaited<ReturnType<typeof person>>) =>
        expect(await me.stories()).toMatchObject([
          { title: 'Mine', body: TEXT, primaryFormat: 'written' },
        ]);
      const chooseVideo = async (page: Page) => {
        await page
          .locator('label')
          .filter({ hasText: 'Upload a video file' })
          .click();
        await expect(start(page, 'Share my video')).toBeEnabled();
      };

      for (const pressed of ['before', 'after'] as const)
        test(`pressed ${pressed} that save is answered: an empty story opens, and the old words are under “Your drafts” (REQ-SHR-172, REQ-SHR-164)`, async ({
          page,
          request,
        }) => {
          const { me, creates, end } = await sending(page, request);
          const listed = page.getByRole('button', { name: 'Continue “Mine”' });
          if (pressed === 'after') {
            end('answer');
            await expect(listed).toBeVisible();
            await start(page).click();
          } else {
            await start(page).click();
            await expect(start(page)).toBeDisabled();
            end('answer');
          }
          await page.getByRole('button', { name: 'Start writing' }).click();
          await step(page, 'Write your story');
          await expect(field(page, 'Title')).toHaveValue('');
          await expect(field(page, 'Your story')).toHaveValue('');
          await onlyMine(me);
          expect(creates.sent).toBe(1);
          await page.getByRole('button', { name: 'Back' }).click();
          await page.getByRole('button', { name: 'Back' }).click();
          await listed.click();
          await expect(field(page, 'Your story')).toHaveValue(TEXT);
        });

      test('another type chosen, and the save works: an empty story of that type opens (REQ-SHR-172, REQ-SHR-164)', async ({
        page,
        request,
      }) => {
        const { me, end } = await sending(page, request);
        await chooseVideo(page);
        await start(page, 'Share my video').click();
        await expect(start(page, 'Share my video')).toBeDisabled();
        end('answer');
        await fromPrepare(page);
        await expect(field(page, 'Title')).toHaveValue('');
        await onlyMine(me);
      });

      test('the save fails: the old words open again, a written story still when another type was chosen, and are saved as one draft (REQ-SHR-173, REQ-SHR-034, REQ-SAV-003)', async ({
        page,
        request,
      }) => {
        const { me, end } = await sending(page, request);
        await chooseVideo(page);
        await start(page, 'Share my video').click();
        await expect(start(page, 'Share my video')).toBeDisabled();
        end('none');
        await page.getByRole('button', { name: 'Start writing' }).click();
        await step(page, 'Write your story');
        await expect(field(page, 'Title')).toHaveValue('Mine');
        await expect(field(page, 'Your story')).toHaveValue(TEXT);
        await saysOffline(page);
        await page.getByRole('button', { name: 'Try saving again' }).click();
        await saved(page);
        await onlyMine(me);
      });

      test('no answer within 10 seconds: the old words open again, and the answer after that empties nothing, keeps their type and makes no second draft (REQ-SHR-173, REQ-SHR-034, REQ-SAV-003)', async ({
        page,
        request,
      }) => {
        const { me, creates, end } = await sending(page, request);
        await chooseVideo(page);
        await pressAndWait(page, start(page, 'Share my video'));
        await page.getByRole('button', { name: 'Start writing' }).click();
        await step(page, 'Write your story');
        await expect(field(page, 'Your story')).toHaveValue(TEXT);
        end('answer');
        await saved(page);
        await expect(field(page, 'Title')).toHaveValue('Mine');
        await expect(field(page, 'Your story')).toHaveValue(TEXT);
        await writeAndSave(page, LATER);
        expect(await me.stories()).toMatchObject([
          { title: 'Mine', body: LATER, primaryFormat: 'written' },
        ]);
        expect(creates.sent).toBe(1);
      });

      test('pressed twice: one save, one draft and one empty story (REQ-SHR-172, REQ-SAV-003)', async ({
        page,
        request,
      }) => {
        const { me, creates, end } = await sending(page, request);
        await start(page).evaluate((el: HTMLButtonElement) => {
          el.click();
          el.click();
        });
        end('answer');
        await page.getByRole('button', { name: 'Start writing' }).click();
        await step(page, 'Write your story');
        await expect(field(page, 'Your story')).toHaveValue('');
        await onlyMine(me);
        expect(creates.sent).toBe(1);
      });
    });

    test.describe('the first step, once the last try failed', () => {
      const notice = (page: Page) => page.locator('[data-not-saved]');
      const toFirstStep = async (page: Page) => {
        await page.getByRole('button', { name: 'Back' }).click();
        await step(page, 'Prepare your story');
        await page.getByRole('button', { name: 'Back' }).click();
        await step(page, 'How would you like to share?');
      };

      test('it says “Not saved yet.” with “Try again” until the words are saved; other pages say nothing (REQ-ERR-049, REQ-SAV-010, REQ-ERR-008)', async ({
        page,
        request,
      }) => {
        const me = await mineSaved(page, request);
        const saves = await savesFail(page);
        await write(page, LATER);
        await saysOffline(page);
        await toFirstStep(page);
        await nextTry(page, saves, HALF_A_MINUTE);
        await expect(notice(page)).toHaveCount(0);
        await nextTry(page, saves, TWO_MINUTES);
        await expect(notice(page).locator('p').first()).toHaveText(
          `${NO_ANSWER} Not saved yet.`,
        );
        await expect(notice(page)).toContainText('Reference:');
        await expect(notice(page)).not.toContainText('Mine');
        await expectNoHorizontalOverflow(page);
        await expectTarget(page, tryAgain(page));

        // Three new tries: still said while they go.
        await tryAgain(page).click();
        await expect(notice(page).locator('p').first()).toHaveText(
          `${NO_ANSWER} ${SHORTLY}`,
        );
        await expect(tryAgain(page)).toHaveCount(0);
        expect(saves.sent).toBe(4);
        await nextTry(page, saves, HALF_A_MINUTE);
        await nextTry(page, saves, TWO_MINUTES);
        await expect(tryAgain(page)).toBeVisible();

        await headerLink(page, 'About');
        await expect(page).toHaveURL(/\/about$/);
        // The share page is still there, out of sight.
        await expect(
          page.getByText('Not saved yet.').filter({ visible: true }),
        ).toHaveCount(0);
        await headerLink(page, 'Share your story');
        await expect(notice(page)).toBeVisible();

        saves.up();
        await tryAgain(page).click();
        await expect(notice(page)).toHaveCount(0);
        await bodyIs(me, LATER);
        expect(await closeAsks(page)).toBeNull();
      });

      test('for a story never saved, on a page loaded in full too (REQ-ERR-049, REQ-SAV-010)', async ({
        page,
        request,
      }) => {
        const me = await person(page, request, SIGNED_UP);
        await page.clock.install();
        await toWrite(page);
        const creates = counted(page, 'POST');
        const create = `${STUB_USER_URL}/v1/stories`;
        let fail = Promise.resolve();
        await page.route(create, async (route) => {
          if (route.request().method() !== 'POST') return route.fallback();
          creates.sent++;
          await fail;
          return route.abort('connectionrefused');
        });
        await field(page, 'Title').fill('Mine');
        await field(page, 'Your story').fill(TEXT);
        await saysOffline(page);
        page.on('dialog', (d) => void d.accept());
        // The page's first create fails once its clock has stopped.
        let failNow = () => undefined as void;
        fail = new Promise((r) => (failNow = r));
        await page.goto(SHARE);
        await expect.poll(() => creates.sent).toBe(2);
        await expect(start(page)).toBeEnabled();
        await stopClock(page);
        failNow();
        await nextTry(page, creates, HALF_A_MINUTE);
        await nextTry(page, creates, TWO_MINUTES);
        await expect(notice(page)).toContainText('Not saved yet.');
        await page.unroute(create);
        await tryAgain(page).click();
        await expect(
          page.getByRole('button', { name: 'Continue “Mine”' }),
        ).toBeVisible();
        await expect(notice(page)).toHaveCount(0);
        expect(await me.stories()).toMatchObject([
          { title: 'Mine', body: TEXT },
        ]);
      });

      test('it never shows beside the new story’s notice for the same words (REQ-SHR-170)', async ({
        page,
        request,
      }) => {
        const me = await mineSaved(page, request);
        const saves = await savesFail(page);
        await write(page, LATER);
        await saysOffline(page);
        await nextTry(page, saves, HALF_A_MINUTE);
        await nextTry(page, saves, TWO_MINUTES);
        await toFirstStep(page);
        await expect(notice(page)).toBeVisible();
        await page.getByRole('button', { name: 'Write my story' }).click();
        await step(page, 'Prepare your story');
        const unsent = page.locator('[data-unsent]');
        await expect(unsent).toBeVisible();
        await expect(notice(page)).toHaveCount(0);
        await page.getByRole('button', { name: 'Back' }).click();
        await expect(notice(page)).toBeVisible();
        await expect(unsent).toHaveCount(0);
        saves.up();
        await tryAgain(page).click();
        await expect(notice(page)).toHaveCount(0);
        await bodyIs(me, LATER);
        await page.getByRole('button', { name: 'Write my story' }).click();
        await step(page, 'Prepare your story');
        await expect(unsent).toHaveCount(0);
      });

      test('words refused because the story changed elsewhere have no “Not saved yet.” there (REQ-ERR-049, REQ-ERR-038)', async ({
        page,
        request,
      }) => {
        const me = await mineSaved(page, request);
        const [story] = await me.stories();
        await me.editElsewhere(story.id, story.version, { body: 'Theirs.' });
        await write(page, LATER);
        await expect(askedToReload(page)).toBeVisible();
        await toFirstStep(page);
        await page.clock.fastForward('30:00');
        await caughtUp(page);
        await expect(notice(page)).toHaveCount(0);
      });

      test('“Prepare your story” says it too, with “Try again”, and while the page has tries left it does not (REQ-ERR-049)', async ({
        page,
        request,
      }) => {
        const me = await mineSaved(page, request);
        const saves = await savesFail(page);
        await write(page, LATER);
        await saysOffline(page);
        await nextTry(page, saves, HALF_A_MINUTE);
        await expect.poll(() => saves.ended).toBe(2);
        await page.getByRole('button', { name: 'Back' }).click();
        await step(page, 'Prepare your story');
        await expect(notice(page)).toHaveCount(0);
        await nextTry(page, saves, TWO_MINUTES);
        await expect(notice(page).locator('p').first()).toHaveText(
          `${NO_ANSWER} Not saved yet.`,
        );
        await expectNoHorizontalOverflow(page);
        await expectTarget(page, tryAgain(page));
        saves.up();
        await tryAgain(page).click();
        await expect(notice(page)).toHaveCount(0);
        await bodyIs(me, LATER);
      });
    });

    test('the share page loaded in full with a story never created yet creates it at once, once, and lists it under “Your drafts” (REQ-SAV-010, REQ-SAV-003, REQ-SHR-164)', async ({
      page,
      request,
    }) => {
      const me = await person(page, request, SIGNED_UP);
      await toWrite(page);
      const create = `${STUB_USER_URL}/v1/stories`;
      await page.route(create, (route) =>
        route.request().method() === 'POST'
          ? route.abort('connectionrefused')
          : route.fallback(),
      );
      await field(page, 'Title').fill('Mine');
      await field(page, 'Your story').fill(TEXT);
      await saysOffline(page);
      await page.unroute(create);
      page.on('dialog', (d) => void d.accept());
      await page.goto(SHARE);
      await page.getByRole('button', { name: 'Continue “Mine”' }).click();
      await step(page, 'Write your story');
      await expect(field(page, 'Your story')).toHaveValue(TEXT);
      expect(await me.stories()).toMatchObject([{ title: 'Mine', body: TEXT }]);
    });
  });

  test('closing the page while words aren’t saved yet brings the browser’s own question; once saved, nothing is asked (REQ-SAV-008)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    await field(page, 'Title').fill('Mine');
    await field(page, 'Your story').fill(TEXT);
    await saved(page);
    // Moving between steps in the page asks nothing.
    let asked = false;
    page.on('dialog', () => {
      asked = true;
    });
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'Prepare your story');
    await page.getByRole('button', { name: 'Start writing' }).click();
    await step(page, 'Write your story');
    expect(asked).toBe(false);

    await page.context().setOffline(true);
    await field(page, 'Your story').fill(`${TEXT} Written offline.`);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'offline',
    );
    expect(await closeAsks(page)).toBe('beforeunload');
    // Dismissed: the page and its words stay.
    await expect(field(page, 'Your story')).toHaveValue(
      `${TEXT} Written offline.`,
    );

    await page.context().setOffline(false);
    await saved(page);
    expect((await me.stories())[0].body).toBe(`${TEXT} Written offline.`);
    expect(await closeAsks(page)).toBeNull();
  });

  test('after a refused save, the page’s own Reload asks nothing; closing the page asks while the words wait under “Your unsaved changes”, and not after Discard (REQ-SAV-008, REQ-SAV-006)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await refusedSave(page, me);
    // Asked to reload, this tab's words aren't saved: closing asks first.
    expect(await closeAsks(page)).toBe('beforeunload');
    let asked = false;
    page.on('dialog', () => {
      asked = true;
    });
    await askedToReload(page).getByRole('button', { name: 'Reload' }).click();
    await expect(unsavedPanel(page)).toContainText('My new title');
    expect(asked).toBe(false);
    // Those words were never saved: closing asks until they're discarded.
    expect(await closeAsks(page)).toBe('beforeunload');
    await unsavedPanel(page).getByRole('button', { name: 'Discard' }).click();
    await expect(unsavedPanel(page)).toHaveCount(0);
    expect(await closeAsks(page)).toBeNull();
  });

  test('a link to another page while words aren’t saved yet asks nothing; closing or reloading there asks; back online there, the words save by themselves and nothing is asked (REQ-SAV-008, REQ-SAV-007)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    await field(page, 'Title').fill('Mine');
    await field(page, 'Your story').fill(TEXT);
    await saved(page);
    // Our server doesn't answer, but the browser is online, so the site's pages still load.
    const saves = `${STUB_USER_URL}/v1/stories/**`;
    await page.route(saves, (route) =>
      route.request().method() === 'PATCH'
        ? route.abort('connectionrefused')
        : route.fallback(),
    );
    await field(page, 'Your story').fill(`${TEXT} Not sent yet.`);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'offline',
    );
    let asked = false;
    page.on('dialog', () => {
      asked = true;
    });
    await headerLink(page, 'About');
    await expect(page).toHaveURL(/\/about$/);
    expect(asked).toBe(false);
    // Here too, while those words aren't saved: closing or reloading asks.
    expect(await reloadAsks(page)).toBe('beforeunload');
    await expect(page).toHaveURL(/\/about$/);

    // Back online on this page: the kept words go by themselves, as the usual save.
    await page.unroute(saves);
    await page.context().setOffline(true);
    await page.context().setOffline(false);
    await expect
      .poll(async () => (await me.stories())[0].body)
      .toBe(`${TEXT} Not sent yet.`);
    await expect.poll(() => unsavedLeft(page)).toBe(false);
    expect(await closeAsks(page)).toBeNull();
  });

  // A browser can refuse the tab's storage, blocked or full: unsaved words are then kept by the
  // page itself, and everything that looks after them works the same.
  for (const refused of ['blocked', 'full'] as const) {
    const onSharePage = async (page: Page) => {
      if (refused === 'blocked') await blockTabStorage(page);
      await toWrite(page);
      if (refused === 'full') await fillTabStorage(page);
    };

    test(`with the tab’s storage ${refused}, a new story’s words stay in the box through its first save, and saving goes on (REQ-SAV-007, REQ-SHR-034)`, async ({
      page,
      request,
    }) => {
      const me = await person(page, request, SIGNED_UP);
      await onSharePage(page);
      await field(page, 'Title').fill('Mine');
      await field(page, 'Your story').fill(TEXT);
      await saved(page);
      await expect(field(page, 'Your story')).toHaveValue(TEXT);
      await field(page, 'Title').fill('Mine, longer');
      await expect
        .poll(async () => (await me.stories())[0])
        .toMatchObject({ title: 'Mine, longer', body: TEXT });
      await saved(page);
      expect(await closeAsks(page)).toBeNull();
    });

    test(`with the tab’s storage ${refused}, closing asks while words aren’t saved, on another page too, and not once they are (REQ-SAV-008)`, async ({
      page,
      request,
    }) => {
      const me = await person(page, request, SIGNED_UP);
      if (refused === 'blocked') await blockTabStorage(page);
      await toWrite(page);
      await field(page, 'Title').fill('Written offline');
      await field(page, 'Your story').fill(TEXT);
      await saved(page);
      if (refused === 'full') await fillTabStorage(page);
      const answerSaves = await savesUnanswered(page);
      await field(page, 'Your story').fill(`${TEXT} Not sent.`);
      expect(await closeAsks(page)).toBe('beforeunload');
      await saysOffline(page);
      expect(await closeAsks(page)).toBe('beforeunload');
      await headerLink(page, 'About');
      await expect(page).toHaveURL(/\/about$/);
      expect(await closeAsks(page)).toBe('beforeunload');
      await answerSaves();
      await backToWriting(page, true);
      await writeAndSave(page, `${TEXT} Sent now.`);
      expect((await me.stories())[0].body).toBe(`${TEXT} Sent now.`);
      expect(await closeAsks(page)).toBeNull();
    });

    test(`with the tab’s storage ${refused}, unsaved words are still there after another page and back (REQ-SHR-034)`, async ({
      page,
      request,
    }) => {
      await person(page, request, SIGNED_UP);
      if (refused === 'blocked') await blockTabStorage(page);
      await toWrite(page);
      await field(page, 'Title').fill('Written offline');
      await field(page, 'Your story').fill(TEXT);
      await saved(page);
      if (refused === 'full') await fillTabStorage(page);
      await savesUnanswered(page);
      await field(page, 'Your story').fill(`${TEXT} Not sent.`);
      await saysOffline(page);
      await headerLink(page, 'About');
      await expect(page).toHaveURL(/\/about$/);
      await backToWriting(page, true);
      await expect(field(page, 'Your story')).toHaveValue(`${TEXT} Not sent.`);
    });

    test(`with the tab’s storage ${refused}, a story not created yet is still there after another page and back (REQ-SHR-034, REQ-SAV-008)`, async ({
      page,
      request,
    }) => {
      await person(page, request, SIGNED_UP);
      await onSharePage(page);
      await field(page, 'Title').fill('Only a title');
      await headerLink(page, 'About');
      await expect(page).toHaveURL(/\/about$/);
      await backToWriting(page, false);
      await expect(field(page, 'Title')).toHaveValue('Only a title');
      expect(await closeAsks(page)).toBe('beforeunload');
    });

    test(`with the tab’s storage ${refused}, back online on another page the unsaved words save by themselves, and nothing is asked then (REQ-SAV-007, REQ-SAV-008)`, async ({
      page,
      request,
    }) => {
      const me = await person(page, request, SIGNED_UP);
      if (refused === 'blocked') await blockTabStorage(page);
      await toWrite(page);
      await field(page, 'Title').fill('Mine');
      await field(page, 'Your story').fill(TEXT);
      await saved(page);
      if (refused === 'full') await fillTabStorage(page);
      const answerSaves = await savesUnanswered(page);
      await field(page, 'Your story').fill(`${TEXT} Not sent yet.`);
      await saysOffline(page);
      await headerLink(page, 'About');
      await expect(page).toHaveURL(/\/about$/);
      await answerSaves();
      const answered = page.waitForResponse(
        (r) => r.request().method() === 'PATCH' && r.ok(),
      );
      await page.context().setOffline(true);
      await page.context().setOffline(false);
      await answered;
      await expect
        .poll(async () => (await me.stories())[0].body)
        .toBe(`${TEXT} Not sent yet.`);
      expect(await closeAsks(page)).toBeNull();
    });
  }

  // The terms of use changed while the person was writing: their next save is refused until they
  // agree, on the terms' own page. Nothing typed is lost on the way there or back, whatever the
  // tab's storage does, and nothing is asked.
  for (const storage of ['working', 'blocked', 'full'] as const) {
    /** “Mine” is saved, the terms change, and the next words are refused: on the terms' page. */
    const sentToTerms = async (
      page: Page,
      me: Awaited<ReturnType<typeof person>>,
    ) => {
      if (storage === 'blocked') await blockTabStorage(page);
      await toWrite(page);
      await field(page, 'Title').fill('Mine');
      await field(page, 'Your story').fill(TEXT);
      await saved(page);
      if (storage === 'full') await fillTabStorage(page);
      const asked: string[] = [];
      page.on('dialog', (d) => {
        asked.push(d.type());
        void d.accept();
      });
      await me.agreements({ terms: 1 });
      await field(page, 'Your story').fill(`${TEXT} Newer.`);
      await onTerms(page);
      return asked;
    };
    const onTerms = async (page: Page) => {
      await expect(page).toHaveURL(/\/consent\/terms\?redirect_url=/);
      await expect(
        page.getByRole('heading', { name: 'Our terms of use have changed' }),
      ).toBeVisible();
    };
    const agree = async (page: Page) => {
      await tick(page, /I agree to version 2 of the terms of use/);
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
    };

    test(`newer terms while writing, with the tab’s storage ${storage}: the terms’ page asks to agree, and agreeing comes back to the words and saves them, each time the terms change (REQ-CON-017, REQ-SAV-008, REQ-SHR-034)`, async ({
      page,
      request,
    }) => {
      const me = await person(page, request, SIGNED_UP);
      const asked = await sentToTerms(page, me);
      await agree(page);
      await expect(field(page, 'Your story')).toHaveValue(`${TEXT} Newer.`);
      await saved(page);
      expect((await me.stories())[0].body).toBe(`${TEXT} Newer.`);

      // Changed again, after agreeing on this same page load.
      await me.agreements({ terms: 1 });
      await field(page, 'Your story').fill(`${TEXT} Newest.`);
      await onTerms(page);
      await agree(page);
      await expect(field(page, 'Your story')).toHaveValue(`${TEXT} Newest.`);
      await saved(page);
      expect((await me.stories())[0].body).toBe(`${TEXT} Newest.`);
      expect(asked).toEqual([]);
      expect(await closeAsks(page)).toBeNull();
    });

    test(`newer terms while writing, with the tab’s storage ${storage}: Back from the terms’ page shows the words as they were left, and the next save asks to agree again (REQ-CON-017, REQ-SAV-008, REQ-SHR-034)`, async ({
      page,
      request,
    }) => {
      const me = await person(page, request, SIGNED_UP);
      const asked = await sentToTerms(page, me);
      await page.goBack();
      await expect(field(page, 'Your story')).toHaveValue(`${TEXT} Newer.`);
      await expect(page).toHaveURL(/\/share\?draft=/);
      expect((await me.stories())[0].body).toBe(TEXT);
      await field(page, 'Your story').fill(`${TEXT} Newest.`);
      await onTerms(page);
      await agree(page);
      await expect(field(page, 'Your story')).toHaveValue(`${TEXT} Newest.`);
      await saved(page);
      expect((await me.stories())[0].body).toBe(`${TEXT} Newest.`);
      expect(asked).toEqual([]);
    });

    test(`newer terms while writing, with the tab’s storage ${storage}, when the account can’t be read on the terms’ page: Try again reads it again on the page, asking nothing, and agreeing comes back to the words (REQ-ERR-001, REQ-CON-017, REQ-SAV-008, REQ-SHR-034)`, async ({
      page,
      request,
    }) => {
      const me = await person(page, request, SIGNED_UP);
      if (storage === 'blocked') await blockTabStorage(page);
      await toWrite(page);
      await field(page, 'Title').fill('Mine');
      await field(page, 'Your story').fill(TEXT);
      await saved(page);
      if (storage === 'full') await fillTabStorage(page);
      const asked: string[] = [];
      page.on('dialog', (d) => {
        asked.push(d.type());
        void d.dismiss();
      });
      const account = `${STUB_USER_URL}/v1/account`;
      let reads = 0;
      await page.route(account, (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        reads++;
        return route.fulfill({
          status: 500,
          headers: { 'access-control-allow-origin': '*' },
        });
      });
      await me.agreements({ terms: 1 });
      await field(page, 'Your story').fill(`${TEXT} Newer.`);
      await expect(page).toHaveURL(/\/consent\/terms\?redirect_url=/);
      const notice = page
        .getByRole('main')
        .getByRole('alert')
        .filter({ hasText: 'Something went wrong. Please try again later.' });
      const tryAgain = notice.getByRole('button', { name: 'Try again' });
      await expect(tryAgain).toBeVisible();
      expect(reads).toBe(1);

      // Still failing: the same notice, to try again from.
      await tryAgain.click();
      await expect.poll(() => reads).toBe(2);
      await expect(tryAgain).toBeVisible();
      expect(asked).toEqual([]);

      await page.unroute(account);
      await tryAgain.click();
      await onTerms(page);
      await agree(page);
      await expect(field(page, 'Your story')).toHaveValue(`${TEXT} Newer.`);
      await saved(page);
      expect((await me.stories())[0].body).toBe(`${TEXT} Newer.`);
      expect(asked).toEqual([]);
    });

    test(`newer terms before a story is created, with the tab’s storage ${storage}: its words are there after agreeing, and it is created then (REQ-CON-017, REQ-SAV-008, REQ-SHR-034)`, async ({
      page,
      request,
    }) => {
      const me = await person(page, request, SIGNED_UP);
      if (storage === 'blocked') await blockTabStorage(page);
      await toWrite(page);
      if (storage === 'full') await fillTabStorage(page);
      const asked: string[] = [];
      page.on('dialog', (d) => {
        asked.push(d.type());
        void d.accept();
      });
      await me.agreements({ terms: 1 });
      await field(page, 'Title').fill('Mine');
      await field(page, 'Your story').fill(TEXT);
      await onTerms(page);
      await agree(page);
      await fromFirstStep(page, false);
      await expect(field(page, 'Title')).toHaveValue('Mine');
      await expect(field(page, 'Your story')).toHaveValue(TEXT);
      await saved(page);
      expect((await me.stories()).map((x) => x.body)).toEqual([TEXT]);
      expect(asked).toEqual([]);
    });

    test(`newer terms while writing, with the tab’s storage ${storage}, when the terms’ page can’t be fetched within this one: ${storage === 'working' ? 'it loads in full, asking nothing, and the words are there after it' : 'the browser asks before it loads the page in full, and Stay keeps the words and the page working'} (REQ-CON-017, REQ-SAV-008, REQ-SHR-034)`, async ({
      page,
      request,
    }) => {
      const me = await person(page, request, SIGNED_UP);
      if (storage === 'blocked') await blockTabStorage(page);
      await toWrite(page);
      await field(page, 'Title').fill('Mine');
      await field(page, 'Your story').fill(TEXT);
      await saved(page);
      if (storage === 'full') await fillTabStorage(page);
      // Only what Next fetches to move within the page: a full load of it works.
      await page.route('**/consent/terms?**', (route) =>
        route.request().headers().rsc
          ? route.abort('connectionrefused')
          : route.fallback(),
      );
      const asked: string[] = [];
      page.on('dialog', (d) => {
        asked.push(d.type());
        void d.dismiss();
      });
      await me.agreements({ terms: 1 });
      await field(page, 'Your story').fill(`${TEXT} Newer.`);
      if (storage === 'working') {
        await onTerms(page);
        await agree(page);
        await expect(field(page, 'Your story')).toHaveValue(`${TEXT} Newer.`);
        await saved(page);
        expect((await me.stories())[0].body).toBe(`${TEXT} Newer.`);
        expect(asked).toEqual([]);
        return;
      }
      await expect.poll(() => asked).toEqual(['beforeunload']);
      await expect(field(page, 'Your story')).toHaveValue(`${TEXT} Newer.`);
      // Reached again, the next save asks to agree, and nothing was lost.
      await page.unroute('**/consent/terms?**');
      await field(page, 'Your story').fill(`${TEXT} Newest.`);
      await onTerms(page);
      await agree(page);
      await expect(field(page, 'Your story')).toHaveValue(`${TEXT} Newest.`);
      await saved(page);
      expect((await me.stories())[0].body).toBe(`${TEXT} Newest.`);
      expect(asked).toEqual(['beforeunload']);
    });
  }

  test('with the tab’s storage blocked, each Reload adds to “Your unsaved changes”, closing asks while they wait, and not after Discard (REQ-SAV-006, REQ-SAV-008)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await blockTabStorage(page);
    await refusedSave(page, me);
    await askedToReload(page).getByRole('button', { name: 'Reload' }).click();
    await expect(unsavedPanel(page)).toContainText('My new title');
    // Changed on the other device again, while this tab types again.
    const [story] = await me.stories();
    await me.editElsewhere(story.id, story.version, { title: 'Phone again' });
    await field(page, 'Title').fill('My second title');
    await askedToReload(page).getByRole('button', { name: 'Reload' }).click();
    await expect(field(page, 'Title')).toHaveValue('Phone again');
    await expect(unsavedPanel(page)).toContainText('My second title');
    await expect(unsavedPanel(page)).toContainText('My new title');
    await expect(unsavedPanel(page)).toContainText(`${TEXT} Mine.`);
    expect(await closeAsks(page)).toBe('beforeunload');
    await unsavedPanel(page).getByRole('button', { name: 'Discard' }).click();
    await expect(unsavedPanel(page)).toHaveCount(0);
    expect(await closeAsks(page)).toBeNull();
  });

  test('with the tab’s storage blocked, nothing is asked once the story is sent, “Your unsaved changes” included (REQ-SAV-006, REQ-SAV-008)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await blockTabStorage(page);
    await refusedSave(page, me);
    await askedToReload(page).getByRole('button', { name: 'Reload' }).click();
    await expect(unsavedPanel(page)).toContainText('My new title');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Add some details');
    await page.getByText('Healing', { exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Review and submit');
    expect(await closeAsks(page)).toBe('beforeunload');
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await step(page, 'Thank you for sharing your story');
    expect(await closeAsks(page)).toBeNull();
  });

  test('back online on another page, a draft changed elsewhere meanwhile is not overwritten: it waits for the share page to ask to reload (REQ-SAV-007, REQ-SAV-001)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    await field(page, 'Title').fill('Mine');
    await field(page, 'Your story').fill(TEXT);
    await saved(page);
    const [story] = await me.stories();
    const saves = `${STUB_USER_URL}/v1/stories/**`;
    await page.route(saves, (route) =>
      route.request().method() === 'PATCH'
        ? route.abort('connectionrefused')
        : route.fallback(),
    );
    await field(page, 'Your story').fill(`${TEXT} Not sent yet.`);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'offline',
    );
    await headerLink(page, 'About');
    await expect(page).toHaveURL(/\/about$/);
    await me.editElsewhere(story.id, story.version, {
      body: `${TEXT} From my phone.`,
    });
    await page.unroute(saves);
    let patches = 0;
    await page.route(saves, (route) => {
      if (route.request().method() === 'PATCH') patches++;
      return route.fallback();
    });
    await page.context().setOffline(true);
    await page.context().setOffline(false);
    await expect.poll(() => patches).toBe(1);
    expect((await me.stories())[0].body).toBe(`${TEXT} From my phone.`);
    // Still not saved: closing asks.
    expect(await reloadAsks(page)).toBe('beforeunload');
    // The share page, carrying the draft on, asks to reload (REQ-SAV-001).
    await headerLink(page, 'Share your story');
    await page.getByRole('button', { name: 'Continue “Mine”' }).click();
    await expect(askedToReload(page)).toBeVisible();
    // The share page's own save of the kept copy is refused too: the newer version stands.
    expect((await me.stories())[0].body).toBe(`${TEXT} From my phone.`);
  });

  /**
   * The draft “Mine” with words our server didn't answer for, then on My submissions. `saves`
   * counts the saves sent from then on, which our server answers again.
   */
  async function unsavedThenSubmissions(page: Page) {
    await toWrite(page);
    await field(page, 'Title').fill('Mine');
    await field(page, 'Your story').fill(TEXT);
    await saved(page);
    const answerSaves = await savesUnanswered(page);
    await field(page, 'Your story').fill(`${TEXT} Not sent yet.`);
    await saysOffline(page);
    await accountButton(page).click();
    await page.getByRole('link', { name: 'My submissions' }).click();
    await expect(page).toHaveURL(/\/my-submissions$/);
    // Listed, before anything changes it.
    await expect(page.locator('[data-submission]')).toHaveCount(1);
    await answerSaves();
    const saves: number[] = [];
    page.on('response', (r) => {
      if (r.request().method() === 'PATCH') saves.push(r.status());
    });
    return saves;
  }
  /** On My submissions, deletes the one draft there. */
  const deleteDraft = async (page: Page) => {
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('button', { name: 'Delete draft' }).click();
  };
  /** Something in between answers deletions, which never reach our server. */
  const answerDeletes = (page: Page, status: number, body: string) =>
    page.route(`${STUB_USER_URL}/v1/stories/**`, (route) =>
      route.request().method() === 'DELETE'
        ? route.fulfill({
            status,
            body,
            headers: { 'access-control-allow-origin': '*' },
            ...(body ? { contentType: 'application/json' } : {}),
          })
        : route.fallback(),
    );
  const backOnline = async (page: Page) => {
    await page.context().setOffline(true);
    await page.context().setOffline(false);
  };

  test('a story deleted from My submissions takes its unsaved words with it: kept until the deletion is confirmed, then closing asks nothing, nothing more of it is sent, and the share page says nothing of it (REQ-PRO-021, REQ-SAV-008, REQ-SAV-007)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    const saves = await unsavedThenSubmissions(page);
    let release = () => undefined as void;
    const released = new Promise<void>((r) => (release = r));
    let deletes = 0;
    await page.route(`${STUB_USER_URL}/v1/stories/**`, async (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      deletes++;
      if (deletes === 1) return route.abort('connectionrefused');
      await released;
      return route.fallback();
    });
    const askDelete = async () => {
      const confirm = page.getByRole('button', { name: 'Delete draft' });
      if (!(await confirm.isVisible()))
        await page.getByRole('button', { name: 'Delete', exact: true }).click();
      await confirm.click();
    };
    // Not deleted (no answer), then not known yet: the words are still there to lose.
    await askDelete();
    await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
    expect(await closeAsks(page)).toBe('beforeunload');
    await askDelete();
    await expect.poll(() => deletes).toBe(2);
    expect(await closeAsks(page)).toBe('beforeunload');

    release();
    await expect(page.locator('[data-notice]')).toContainText(
      '“Mine” is deleted.',
    );
    expect(await me.stories()).toEqual([]);
    expect(await unsavedLeft(page)).toBe(false);
    await backOnline(page);
    // The share page, kept as it was left, starts afresh with nothing to say of that story.
    await headerLink(page, 'Share your story');
    await expect(
      page.getByRole('button', { name: 'Write my story' }),
    ).toBeVisible();
    await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(
      0,
    );
    expect(saves).toEqual([]);
    expect(await closeAsks(page)).toBeNull();
  });

  // Only 204 is our server's answer to a deletion. Anything else (a proxy, a deployment gone
  // wrong) removes no words, and the page says what the list, read again, shows.
  for (const [answer, status, body] of [
    ['an empty 200', 200, ''],
    ['an empty 202', 202, ''],
    ['a JSON 200', 200, '{"ok":true}'],
    ['a 304', 304, ''],
    ['a 404', 404, ''],
  ] as const) {
    test(`deleting a story from My submissions, answered with ${answer} while it is still there, says it didn’t work and keeps its unsaved words (REQ-PRO-021, REQ-SAV-008)`, async ({
      page,
      request,
    }) => {
      const me = await person(page, request, SIGNED_UP);
      await unsavedThenSubmissions(page);
      await answerDeletes(page, status, body);
      await deleteDraft(page);
      await expect(page.getByRole('main').getByRole('alert')).toContainText(
        'Something went wrong. Please try again later.',
      );
      await expect(page.locator('[data-notice]')).toBeEmpty();
      await expect(page.locator('[data-submission]')).toHaveCount(1);
      expect(await me.stories()).toHaveLength(1);
      expect(await unsavedLeft(page)).toBe(true);
      expect(await closeAsks(page)).toBe('beforeunload');
    });
  }

  test('deleting a story from My submissions that is already gone, when the list can’t be read again: nothing is said to be deleted, and its unsaved words stay (REQ-PRO-021, REQ-SAV-008)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await unsavedThenSubmissions(page);
    await me.deleteElsewhere((await me.stories())[0]);
    const list = `${STUB_USER_URL}/v1/account/stories?**`;
    await page.route(list, (route) => route.abort('connectionrefused'));
    await deleteDraft(page);
    // The list can't be read: nothing is known.
    await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
    await expect(page.locator('[data-notice]')).toBeEmpty();
    expect(await unsavedLeft(page)).toBe(true);

    await page.unroute(list);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator('[data-submissions-empty]')).toBeVisible();
    expect(await unsavedLeft(page)).toBe(true);
  });

  test('deleting a story from My submissions that another device deleted first says it is deleted, and keeps its unsaved words (REQ-PRO-021, REQ-SAV-008)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await unsavedThenSubmissions(page);
    await me.deleteElsewhere((await me.stories())[0]);
    await deleteDraft(page);
    await expect(page.locator('[data-notice]')).toContainText(
      '“Mine” is deleted.',
    );
    await expect(page.locator('[data-submissions-empty]')).toBeVisible();
    expect(await unsavedLeft(page)).toBe(true);
    expect(await closeAsks(page)).toBe('beforeunload');
  });

  /** Something in between answers `what` with 200 and `body`, which isn't our server's answer. */
  const wrongly = (page: Page, what: string, method: string, body: unknown) =>
    page.route(`${STUB_USER_URL}${what}`, (route) =>
      route.request().method() === method
        ? route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'access-control-allow-origin': '*' },
            body: JSON.stringify(body),
          })
        : route.fallback(),
    );
  const ONE_STORY = '/v1/account/stories/*';

  for (const [answer, wrong] of [
    ['isn’t a story', () => ({ ok: true })],
    [
      'is another story',
      (mine: object) => ({ ...mine, id: 'other', status: 'pending' }),
    ],
  ] as const) {
    test(`opening a draft when the answer ${answer}: it says something went wrong and keeps the unsaved words, and Try again brings them back (REQ-SHR-034, REQ-SAV-008)`, async ({
      page,
      request,
    }) => {
      const me = await person(page, request, SIGNED_UP);
      await unsavedThenSubmissions(page);
      await wrongly(page, ONE_STORY, 'GET', wrong((await me.stories())[0]));
      await page.goBack();
      await expect(page.getByRole('main').getByRole('alert')).toHaveText(
        'Something went wrong',
      );
      expect(await unsavedLeft(page)).toBe(true);
      expect(await closeAsks(page)).toBe('beforeunload');

      await page.unroute(`${STUB_USER_URL}${ONE_STORY}`);
      await page.getByRole('button', { name: 'Try again' }).click();
      await expect(field(page, 'Your story')).toHaveValue(
        `${TEXT} Not sent yet.`,
      );
      await saved(page);
      expect((await me.stories())[0].body).toBe(`${TEXT} Not sent yet.`);
    });
  }

  test('a save refused as changed elsewhere, when the answer to reading the story isn’t a story: the words stay on the page through Reload, and once it can be read they are in “Your unsaved changes” (REQ-SAV-001, REQ-SAV-006, REQ-SAV-008)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    await field(page, 'Title').fill('Mine');
    await field(page, 'Your story').fill(TEXT);
    await saved(page);
    const [story] = await me.stories();
    await me.editElsewhere(story.id, story.version, { title: 'Theirs' });
    await wrongly(page, ONE_STORY, 'GET', { ok: true });
    await field(page, 'Your story').fill(`${TEXT} Mine, not sent.`);
    const reload = askedToReload(page).getByRole('button', { name: 'Reload' });
    await expect(reload).toBeVisible();
    await reload.click();
    await expect(askedToReload(page)).toContainText(
      'Something went wrong. Please try again later.',
    );
    await expect(field(page, 'Your story')).toHaveValue(
      `${TEXT} Mine, not sent.`,
    );
    expect(await unsavedLeft(page)).toBe(true);
    expect(await closeAsks(page)).toBe('beforeunload');

    await page.unroute(`${STUB_USER_URL}${ONE_STORY}`);
    await reload.click();
    await expect(field(page, 'Title')).toHaveValue('Theirs');
    await expect(unsavedPanel(page)).toContainText('Mine, not sent.');
  });

  test('a save answered for another story isn’t taken as saved: the words stay, and the next save sends them (REQ-SAV-007, REQ-SAV-008)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    await field(page, 'Title').fill('Mine');
    await field(page, 'Your story').fill(TEXT);
    await saved(page);
    await wrongly(page, '/v1/stories/*', 'PATCH', { id: 'other', version: 9 });
    await field(page, 'Your story').fill(`${TEXT} Not sent yet.`);
    await saysOffline(page);
    expect(await unsavedLeft(page)).toBe(true);
    expect(await closeAsks(page)).toBe('beforeunload');

    await page.unroute(`${STUB_USER_URL}/v1/stories/*`);
    await writeAndSave(page, `${TEXT} Sent now.`);
    expect((await me.stories())[0].body).toBe(`${TEXT} Sent now.`);
  });

  test('“Delete my account” answered 200 by something that isn’t our server: nothing is said to be deleted, and the unsaved words stay (REQ-PRO-024, REQ-SAV-008)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await unsavedThenSubmissions(page);
    await wrongly(page, '/v1/account', 'DELETE', { ok: true });
    // The account menu may still be open from the way here.
    await page.keyboard.press('Escape');
    await accountButton(page).click();
    await page.getByRole('link', { name: 'My profile' }).click();
    await expect(page).toHaveURL(/\/account$/);
    const card = page.locator('[data-delete-account]');
    await card.getByRole('button', { name: 'Delete my account' }).click();
    await card.getByLabel('Type delete to confirm').fill('delete');
    await card
      .getByRole('button', { name: 'Delete my account for good' })
      .click();
    await expect(card.getByRole('alert')).toContainText(
      'Something went wrong. Please try again later.',
    );
    await expect(card.locator('[data-deleted]')).toHaveCount(0);
    await expect(page).toHaveURL(/\/account$/);
    expect(await me.stories()).toHaveLength(1);
    expect(await unsavedLeft(page)).toBe(true);
    expect(await closeAsks(page)).toBe('beforeunload');
  });

  test('a story deleted on another device keeps its unsaved words here: sent once each time the browser is back online, the share page says the draft isn’t available, and closing asks (REQ-SAV-007, REQ-SAV-008)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    const saves = await unsavedThenSubmissions(page);
    await me.deleteElsewhere((await me.stories())[0]);
    await backOnline(page);
    await expect.poll(() => saves).toEqual([404]);
    await backOnline(page);
    await expect.poll(() => saves).toEqual([404, 404]);
    // Back, to the share page with the draft in its address.
    await page.goBack();
    await expect(
      page.getByRole('heading', { name: 'This draft isn’t available' }),
    ).toBeVisible();
    expect(saves).toEqual([404, 404]);
    expect(await unsavedLeft(page)).toBe(true);
    expect(await closeAsks(page)).toBe('beforeunload');
  });

  // A fault on our side (a route or a deployment gone wrong) answers as for a story that isn't
  // there: it never costs the person their words.
  for (const [answer, contentType, body] of [
    ['a web page', 'text/html', '<h1>404 Not Found</h1>'],
    [
      'our own “not found”',
      'application/problem+json',
      JSON.stringify({
        type: 'about:blank',
        title: 'Not found',
        status: 404,
        code: 'not_found',
      }),
    ],
  ]) {
    test(`a story our server wrongly says isn’t there (404, ${answer}) keeps its unsaved words through a save, “Write my story”, a delete, back online and opening it, and they are saved once it answers again (REQ-SAV-007, REQ-SAV-008, REQ-SHR-170)`, async ({
      page,
      request,
    }) => {
      const me = await person(page, request, SIGNED_UP);
      await toWrite(page);
      await field(page, 'Title').fill('Mine');
      await field(page, 'Your story').fill(TEXT);
      await saved(page);
      const [{ id }] = await me.stories();
      const refused: string[] = [];
      const ofStory = new RegExp(`/stories/${id}(\\?|$)`);
      await page.route(ofStory, (route) => {
        const method = route.request().method();
        if (method === 'OPTIONS') return route.fallback();
        refused.push(method);
        return route.fulfill({
          status: 404,
          contentType,
          headers: { 'access-control-allow-origin': '*' },
          body,
        });
      });
      const stillKept = async () => {
        expect(await unsavedLeft(page)).toBe(true);
        expect(await closeAsks(page)).toBe('beforeunload');
      };
      const answered = (method: string, times: number) =>
        expect
          .poll(() => refused.filter((m) => m === method).length)
          .toBe(times);

      // The save while typing.
      await field(page, 'Your story').fill(`${TEXT} Not sent yet.`);
      await expect(page.locator('[data-save-state]')).toHaveAttribute(
        'data-save-state',
        'error',
      );
      await answered('PATCH', 1);
      await stillKept();

      // Put away for another story.
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await step(page, 'Prepare your story');
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await step(page, 'How would you like to share?');
      await page.getByRole('button', { name: 'Write my story' }).click();
      await expect(page.locator('[data-unsent]')).toBeVisible();
      await stillKept();

      // Deleted from My submissions, which our server doesn't confirm.
      await accountButton(page).click();
      await page.getByRole('link', { name: 'My submissions' }).click();
      await page.getByRole('button', { name: 'Delete', exact: true }).click();
      await page.getByRole('button', { name: 'Delete draft' }).click();
      await answered('DELETE', 1);
      await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
      await stillKept();

      // Back online: sent once.
      const before = refused.filter((m) => m === 'PATCH').length;
      await backOnline(page);
      await answered('PATCH', before + 1);
      await stillKept();

      // Opened again.
      await page.getByRole('link', { name: /^Continue/ }).click();
      await expect(
        page.getByRole('heading', { name: 'This draft isn’t available' }),
      ).toBeVisible();
      await answered('GET', 1);
      await answered('PATCH', before + 1);
      await stillKept();

      await page.unroute(ofStory);
      await backOnline(page);
      await expect
        .poll(async () => (await me.stories())[0].body)
        .toBe(`${TEXT} Not sent yet.`);
      await expect.poll(() => unsavedLeft(page)).toBe(false);
      expect(await closeAsks(page)).toBeNull();
    });
  }

  test('“My submissions” in the account menu while words aren’t saved yet asks nothing (REQ-SAV-008)', async ({
    page,
    request,
  }) => {
    await person(page, request, SIGNED_UP);
    await toWrite(page);
    await field(page, 'Title').fill('Mine');
    await field(page, 'Your story').fill(TEXT);
    await saved(page);
    await page.route(`${STUB_USER_URL}/v1/stories/**`, (route) =>
      route.request().method() === 'PATCH'
        ? route.abort('connectionrefused')
        : route.fallback(),
    );
    await field(page, 'Your story').fill(`${TEXT} Not sent yet.`);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'offline',
    );
    let asked = false;
    page.on('dialog', (d) => {
      asked = true;
      void d.dismiss();
    });
    await accountButton(page).click();
    await page.getByRole('link', { name: 'My submissions' }).click();
    await expect(page).toHaveURL(/\/my-submissions$/);
    expect(asked).toBe(false);
  });

  test('a link to a draft that isn’t there, named “new”, leaves the story not created yet alone (REQ-SHR-034)', async ({
    page,
    request,
  }) => {
    await person(page, request, SIGNED_UP);
    await toWrite(page);
    await field(page, 'Title').fill('Only a title');
    page.on('dialog', (d) => void d.accept());
    await page.goto(`${SHARE}?draft=new`);
    await expect(
      page.getByRole('heading', { name: 'This draft isn’t available' }),
    ).toBeVisible();
    await page.getByRole('link', { name: 'Start a new story' }).click();
    await page.getByRole('button', { name: 'Write my story' }).click();
    await page.getByRole('button', { name: 'Start writing' }).click();
    await expect(field(page, 'Title')).toHaveValue('Only a title');
  });

  test('a draft put away by “Share my …” unsent, then deleted from My submissions: the share page no longer offers to send it, and closing asks nothing (REQ-PRO-021, REQ-SHR-170, REQ-SAV-008)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, {
      ...SIGNED_UP,
      testimony: 3,
      stories: [
        {
          id: 'unsent',
          title: 'Words on the way',
          body: TEXT,
          primaryFormat: 'written',
        },
      ],
    });
    await page.goto(SHARE);
    await page
      .getByRole('button', { name: 'Continue “Words on the way”' })
      .click();
    await step(page, 'Write your story');
    const save = `${STUB_USER_URL}/v1/stories/unsent`;
    await page.route(save, (route) =>
      route.request().method() === 'PATCH'
        ? route.abort('connectionrefused')
        : route.fallback(),
    );
    await page.getByLabel('Your story').fill(`${TEXT}And then.`);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'offline',
    );
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'Prepare your story');
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'How would you like to share?');
    await page.getByRole('button', { name: 'Write my story' }).click();
    await step(page, 'Prepare your story');
    const notice = page.locator('[data-unsent]');
    await expect(notice).toBeVisible();

    await accountButton(page).click();
    await page.getByRole('link', { name: 'My submissions' }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('button', { name: 'Delete draft' }).click();
    await expect(page.locator('[data-notice]')).toContainText(
      '“Words on the way” is deleted.',
    );
    expect(await me.stories()).toEqual([]);
    await headerLink(page, 'Share your story');
    await page.getByRole('button', { name: 'Write my story' }).click();
    await step(page, 'Prepare your story');
    await expect(notice).toHaveCount(0);
    expect(await closeAsks(page)).toBeNull();
  });

  test('back online while the share page is open, a draft put away by “Share my …” saves by itself and its notice goes (REQ-SAV-007, REQ-SHR-170)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, {
      ...SIGNED_UP,
      testimony: 3,
      stories: [
        {
          id: 'unsent',
          title: 'Words on the way',
          body: TEXT,
          primaryFormat: 'written',
        },
      ],
    });
    await page.goto(SHARE);
    await page
      .getByRole('button', { name: 'Continue “Words on the way”' })
      .click();
    await step(page, 'Write your story');
    const save = `${STUB_USER_URL}/v1/stories/unsent`;
    await page.route(save, (route) =>
      route.request().method() === 'PATCH'
        ? route.abort('connectionrefused')
        : route.fallback(),
    );
    await page.getByLabel('Your story').fill(`${TEXT}And then.`);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'offline',
    );
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'Prepare your story');
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'How would you like to share?');
    await page.getByRole('button', { name: 'Write my story' }).click();
    await step(page, 'Prepare your story');
    const notice = page.locator('[data-unsent]');
    await expect(notice).toBeVisible();

    await page.unroute(save);
    await page.context().setOffline(true);
    await page.context().setOffline(false);
    await expect
      .poll(async () => (await me.stories())[0].body)
      .toBe(`${TEXT}And then.`);
    await expect(notice).toHaveCount(0);
    await expect.poll(() => unsavedLeft(page)).toBe(false);
    expect(await closeAsks(page)).toBeNull();
  });

  test('back online on another page, the save of the kept words is the only one: “online” twice sends one, and the share page opening that draft waits for it, with no ask to reload (REQ-SAV-007, REQ-SAV-001)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    await field(page, 'Title').fill('Mine');
    await field(page, 'Your story').fill(TEXT);
    await saved(page);
    const saves = `${STUB_USER_URL}/v1/stories/**`;
    await page.route(saves, (route) =>
      route.request().method() === 'PATCH'
        ? route.abort('connectionrefused')
        : route.fallback(),
    );
    await field(page, 'Your story').fill(`${TEXT} Not sent yet.`);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'offline',
    );
    await headerLink(page, 'About');
    await expect(page).toHaveURL(/\/about$/);
    await page.unroute(saves);
    // The first PATCH reaches the stub, and its answer waits until released.
    let release = () => undefined as void;
    const released = new Promise<void>((r) => (release = r));
    let patches = 0;
    await page.route(saves, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      patches++;
      if (patches === 1) await released;
      return route.fallback();
    });
    await page.context().setOffline(true);
    await page.context().setOffline(false);
    await expect.poll(() => patches).toBe(1);
    await page.context().setOffline(true);
    await page.context().setOffline(false);

    await headerLink(page, 'Share your story');
    await page.getByRole('button', { name: 'Continue “Mine”' }).click();
    expect(patches).toBe(1);
    release();
    await step(page, 'Write your story');
    await expect(field(page, 'Your story')).toHaveValue(
      `${TEXT} Not sent yet.`,
    );
    expect((await me.stories())[0].body).toBe(`${TEXT} Not sent yet.`);
    expect(patches).toBe(1);
    // Typing on saves on top of it: no ask to reload.
    await field(page, 'Your story').fill(`${TEXT} And more.`);
    await saved(page);
    await expect(askedToReload(page)).toHaveCount(0);
    expect((await me.stories())[0].body).toBe(`${TEXT} And more.`);
    expect(patches).toBe(2);
  });

  test('back online on another page, a story never created yet is created once by itself (REQ-SAV-007, REQ-SAV-003)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    const create = `${STUB_USER_URL}/v1/stories`;
    await page.route(create, (route) =>
      route.request().method() === 'POST'
        ? route.abort('connectionrefused')
        : route.fallback(),
    );
    await field(page, 'Title').fill('Written offline');
    await field(page, 'Your story').fill(TEXT);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'offline',
    );
    await headerLink(page, 'About');
    await expect(page).toHaveURL(/\/about$/);
    expect(await me.stories()).toEqual([]);
    await page.unroute(create);
    await page.context().setOffline(true);
    await page.context().setOffline(false);
    await page.context().setOffline(true);
    await page.context().setOffline(false);
    await expect.poll(async () => (await me.stories()).length).toBe(1);
    await expect.poll(() => unsavedLeft(page)).toBe(false);
    expect(await me.stories()).toMatchObject([
      { title: 'Written offline', body: TEXT },
    ]);
    expect(await closeAsks(page)).toBeNull();
  });

  test('back on the share page while its story is being created by itself: the page waits, then goes on from the story made, and what is typed then is saved (REQ-SAV-007, REQ-SAV-001, REQ-SHR-034)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    const release = await createHeld(page);
    await backWhileCreating(page);
    // The create is on its way. Its own (Next didn't put the page out of sight), or a send it
    // waits for, taking no typing meanwhile (draft-hidden.spec.tsx): either way it ends here.
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'saving',
    );
    release();
    await expect(field(page, 'Your story')).not.toHaveAttribute('readonly');
    await expect(field(page, 'Your story')).toHaveValue(`${TEXT} Typed after.`);
    await expect
      .poll(async () => (await me.stories()).map((x) => x.body))
      .toEqual([`${TEXT} Typed after.`]);

    await writeAndSave(page, `${TEXT} And carried on.`);
    await expect(askedToReload(page)).toHaveCount(0);
    expect((await me.stories()).map((x) => x.body)).toEqual([
      `${TEXT} And carried on.`,
    ]);
    await expect.poll(() => unsavedLeft(page)).toBe(false);
    expect(await closeAsks(page)).toBeNull();
  });

  // The wait takes no typing (the fields are read-only). Phone keyboards and
  // other-language keyboards send words without key presses (an inserted text, a composition),
  // so they are checked here too: none of their words show while it waits, as none could be
  // kept, and once it has caught up the same input is kept and saved.
  test('while the page waits for the create on its way, a phone keyboard’s and an other-language keyboard’s words change nothing; once it has caught up, they are kept and saved (REQ-SAV-007, REQ-SHR-034)', async ({
    page,
    request,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'keyboards through Chromium’s CDP');
    const me = await person(page, request, SIGNED_UP);
    const release = await createHeld(page);
    await backWhileCreating(page);
    const story = field(page, 'Your story');
    const typed = `${TEXT} Typed after.`;
    const cdp = await page.context().newCDPSession(page);
    /** A phone keyboard's word, then a word composed on a Chinese keyboard, at the end. */
    const keyboards = async () => {
      await story.evaluate((el: HTMLTextAreaElement) => {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      });
      await cdp.send('Input.insertText', { text: ' Phone' });
      await cdp.send('Input.imeSetComposition', {
        text: 'ni',
        selectionStart: 2,
        selectionEnd: 2,
      });
      await cdp.send('Input.insertText', { text: '你' });
    };
    await expect(story).toHaveAttribute('readonly');
    await keyboards();
    await expect(story).toHaveValue(typed);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'saving',
    );

    release();
    await expect(story).not.toHaveAttribute('readonly');
    await expect(story).toHaveValue(typed);
    await expect
      .poll(async () => (await me.stories()).map((x) => x.body))
      .toEqual([typed]);
    await keyboards();
    await expect(story).toHaveValue(`${typed} Phone你`);
    await saved(page);
    expect((await me.stories()).map((x) => x.body)).toEqual([
      `${typed} Phone你`,
    ]);
    await expect(askedToReload(page)).toHaveCount(0);
  });

  test('back on the share page after a story was created by itself and its words saved: carrying on saves, with no ask to reload (REQ-SAV-007, REQ-SAV-001)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    const release = await createHeld(page);
    release();
    await expect
      .poll(async () => (await me.stories()).map((x) => x.body))
      .toEqual([`${TEXT} Typed after.`]);
    await expect.poll(() => unsavedLeft(page)).toBe(false);

    await backToWriting(page, true);
    await writeAndSave(page, `${TEXT} And carried on.`);
    await expect(askedToReload(page)).toHaveCount(0);
    expect((await me.stories()).map((x) => x.body)).toEqual([
      `${TEXT} And carried on.`,
    ]);
  });

  // The story was created and saved from another page, and the share page comes back holding it as
  // it was left: not created. It reads the story first; whatever happens to that read, it goes on
  // from the story already made, never by creating it again (the answer, replayed, has the first
  // version, and saving on that is refused as changed elsewhere).
  for (const how of ['answers after Continue is pressed', 'fails'] as const) {
    test(`back on the share page after a story was created and saved by itself, when its read ${how}: it is never created again, and nothing asks to reload (REQ-SAV-007, REQ-SAV-001, REQ-SAV-003)`, async ({
      page,
      request,
    }) => {
      const me = await person(page, request, SIGNED_UP);
      const release = await createHeld(page);
      release();
      await expect
        .poll(async () => (await me.stories()).map((x) => x.body))
        .toEqual([`${TEXT} Typed after.`]);
      await expect.poll(() => unsavedLeft(page)).toBe(false);
      const [{ id }] = await me.stories();

      const creates: string[] = [];
      const refusals: string[] = [];
      page.on('request', (r) => {
        if (r.method() === 'POST' && r.url() === `${STUB_USER_URL}/v1/stories`)
          creates.push(r.url());
      });
      page.on('response', (r) => {
        if (r.status() === 412) refusals.push(r.url());
      });
      let answer = () => undefined as void;
      const answered = new Promise<void>((r) => (answer = r));
      let reads = 0;
      await page.route(
        `${STUB_USER_URL}/v1/account/stories/${id}`,
        async (route) => {
          if (route.request().method() !== 'GET') return route.fallback();
          reads++;
          if (how === 'fails' && reads === 1)
            return route.abort('connectionrefused');
          if (how !== 'fails') await answered;
          return route.fallback();
        },
      );

      await headerLink(page, 'Share your story');
      const carryOn = page.getByRole('button', {
        name: 'Continue “Written offline”',
      });
      await expect(carryOn).toBeVisible();
      await expect.poll(() => reads).toBeGreaterThan(0);
      await carryOn.click();
      answer();
      await step(page, 'Write your story');
      await writeAndSave(page, `${TEXT} And carried on.`);
      await expect(askedToReload(page)).toHaveCount(0);
      expect((await me.stories()).map((x) => x.body)).toEqual([
        `${TEXT} And carried on.`,
      ]);
      expect(creates).toEqual([]);
      expect(refusals).toEqual([]);
    });
  }

  test('back on the share page after a story was created and saved by itself, then changed on another device, when its read fails: it asks to reload and overwrites nothing (REQ-SAV-001, REQ-SAV-006)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    const release = await createHeld(page);
    release();
    await expect
      .poll(async () => (await me.stories()).map((x) => x.body))
      .toEqual([`${TEXT} Typed after.`]);
    await expect.poll(() => unsavedLeft(page)).toBe(false);
    const [story] = await me.stories();
    await me.editElsewhere(story.id, story.version, {
      body: `${TEXT} From my phone.`,
    });
    let reads = 0;
    await page.route(
      `${STUB_USER_URL}/v1/account/stories/${story.id}`,
      (route) =>
        route.request().method() === 'GET' && ++reads === 1
          ? route.abort('connectionrefused')
          : route.fallback(),
    );
    const refused = page.waitForResponse((r) => r.status() === 412);
    await headerLink(page, 'Share your story');
    await refused;
    await fromFirstStep(page, true);
    await expect(askedToReload(page)).toBeVisible();
    expect((await me.stories()).map((x) => x.body)).toEqual([
      `${TEXT} From my phone.`,
    ]);
    await askedToReload(page).getByRole('button', { name: 'Reload' }).click();
    await expect(field(page, 'Your story')).toHaveValue(
      `${TEXT} From my phone.`,
    );
  });

  test('back online again while the save after a create is on its way: still one save at a time, and nothing asked to reload (REQ-SAV-007, REQ-SAV-001)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    const release = await createHeld(page);
    // The save after the create reaches the stub; the first one's answer waits until released.
    let releaseSave = () => undefined as void;
    const saveReleased = new Promise<void>((r) => (releaseSave = r));
    let patches = 0;
    let onTheirWay = 0;
    let most = 0;
    await page.route(`${STUB_USER_URL}/v1/stories/**`, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      patches++;
      most = Math.max(most, ++onTheirWay);
      if (patches === 1) await saveReleased;
      const response = await route.fetch();
      onTheirWay--;
      await route.fulfill({ response });
    });
    release();
    await expect.poll(() => patches).toBe(1);
    await page.context().setOffline(true);
    await page.context().setOffline(false);
    releaseSave();
    await expect
      .poll(async () => (await me.stories()).map((x) => x.body))
      .toEqual([`${TEXT} Typed after.`]);
    await expect.poll(() => unsavedLeft(page)).toBe(false);
    expect(most).toBe(1);
    expect(patches).toBe(1);

    await backToWriting(page, true);
    await writeAndSave(page, `${TEXT} And carried on.`);
    await expect(askedToReload(page)).toHaveCount(0);
    expect(most).toBe(1);
  });

  test('back online on another page while the share page’s own save is still on its way: that save is the only one, and nothing is left unsaved or asked to reload (REQ-SAV-007, REQ-SAV-001)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    await field(page, 'Title').fill('Mine');
    await field(page, 'Your story').fill(TEXT);
    await saved(page);
    const saves = `${STUB_USER_URL}/v1/stories/**`;
    let release = () => undefined as void;
    const released = new Promise<void>((r) => (release = r));
    let patches = 0;
    await page.route(saves, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      patches++;
      if (patches === 1) await released;
      return route.fallback();
    });
    await field(page, 'Your story').fill(`${TEXT} On its way.`);
    await expect.poll(() => patches).toBe(1);
    await headerLink(page, 'About');
    await expect(page).toHaveURL(/\/about$/);
    await page.context().setOffline(true);
    await page.context().setOffline(false);
    release();
    await expect
      .poll(async () => (await me.stories())[0].body)
      .toBe(`${TEXT} On its way.`);
    await expect.poll(() => unsavedLeft(page)).toBe(false);
    expect(patches).toBe(1);
    // Carried on: the words are there, saved, with no ask to reload.
    await headerLink(page, 'Share your story');
    await page.getByRole('button', { name: 'Continue “Mine”' }).click();
    await expect(field(page, 'Your story')).toHaveValue(`${TEXT} On its way.`);
    await field(page, 'Your story').fill(`${TEXT} And on.`);
    await saved(page);
    await expect(askedToReload(page)).toHaveCount(0);
    expect(patches).toBe(2);
  });

  test('a reconnect while the kept words’ send is failing tries again once that send has failed (REQ-SAV-007, REQ-ERR-034)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await toWrite(page);
    await field(page, 'Title').fill('Mine');
    await field(page, 'Your story').fill(TEXT);
    await saved(page);
    const saves = `${STUB_USER_URL}/v1/stories/**`;
    await page.route(saves, (route) =>
      route.request().method() === 'PATCH'
        ? route.abort('connectionrefused')
        : route.fallback(),
    );
    await field(page, 'Your story').fill(`${TEXT} Not sent yet.`);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'offline',
    );
    await headerLink(page, 'About');
    await expect(page).toHaveURL(/\/about$/);
    await page.unroute(saves);
    // The first PATCH is held, then gets no answer; later ones go through.
    let release = () => undefined as void;
    const released = new Promise<void>((r) => (release = r));
    let patches = 0;
    await page.route(saves, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      patches++;
      if (patches > 1) return route.fallback();
      await released;
      return route.abort('connectionrefused');
    });
    await page.context().setOffline(true);
    await page.context().setOffline(false);
    await expect.poll(() => patches).toBe(1);
    // The connection drops and comes back while that send waits.
    await page.context().setOffline(true);
    await page.context().setOffline(false);
    release();
    await expect
      .poll(async () => (await me.stories())[0].body)
      .toBe(`${TEXT} Not sent yet.`);
    await expect.poll(() => unsavedLeft(page)).toBe(false);
  });

  test('the browser’s Back from the share page while words aren’t saved yet asks nothing (REQ-SAV-008)', async ({
    page,
    request,
  }) => {
    await person(page, request, SIGNED_UP);
    await page.goto(`${WEB_SIGNED_IN_URL}/about`);
    await headerLink(page, 'Share your story');
    await page.getByRole('button', { name: 'Write my story' }).click();
    await step(page, 'Your story and your data');
    await tickStoryBoxes(page);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Prepare your story');
    await page.getByRole('button', { name: 'Start writing' }).click();
    await step(page, 'Write your story');
    await page.route(`${STUB_USER_URL}/v1/stories**`, (route) =>
      route.abort('connectionrefused'),
    );
    await field(page, 'Title').fill('Mine');
    await field(page, 'Your story').fill(TEXT);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'offline',
    );
    let asked = false;
    page.on('dialog', (d) => {
      asked = true;
      void d.dismiss();
    });
    for (let i = 0; i < 6 && !page.url().endsWith('/about'); i++) {
      await page.goBack();
    }
    await expect(page).toHaveURL(/\/about$/);
    expect(asked).toBe(false);
  });

  test('text one person left in a shared tab is never shown to the next person (REQ-ACC-010)', async ({
    page,
    request,
  }) => {
    const first = await person(page, request, SIGNED_UP);
    await toWrite(page);
    // Not saved to the server yet (no text): kept in this tab only.
    await page.getByLabel('Title').fill('Something private');
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'unsaved',
    );
    // Someone else signs in in the same tab.
    const other = randomUUID().replace(/-/g, '');
    await request.post(`${STUB_USER_URL}/__e2e/sessions/${other}`, {
      data: {
        ...SIGNED_UP,
        testimony: 3,
      },
    });
    await page.evaluate((s) => {
      window.localStorage.setItem('e2e-session', s);
      window.localStorage.setItem('e2e-person', 'user_e2eother');
    }, other);
    await first.leaveTab();
    await page.addInitScript((s) => {
      window.localStorage.setItem('e2e-session', s);
      window.localStorage.setItem('e2e-person', 'user_e2eother');
    }, other);
    await page.reload();
    expect(
      await page.evaluate(() => window.localStorage.getItem('e2e-session')),
    ).toBe(other);
    await page.getByRole('button', { name: 'Write my story' }).click();
    await page.getByRole('button', { name: 'Start writing' }).click();
    await expect(page.getByLabel('Title')).toHaveValue('');
    expect(
      await page.evaluate(() => JSON.stringify(window.sessionStorage)),
    ).not.toContain('Something private');
  });

  /** A person with one draft ready to submit, on its Review step. */
  async function atReview(
    page: Page,
    request: APIRequestContext,
    id: string,
    seed: Seed = {},
  ) {
    const me = await person(page, request, {
      ...SIGNED_UP,
      testimony: 3,
      ...seed,
      stories: [
        {
          id,
          title: 'Almost there',
          body: TEXT,
          primaryFormat: 'written',
          themeIds: ['hope'],
        },
      ],
    });
    await page.goto(SHARE);
    await page.getByRole('button', { name: 'Continue “Almost there”' }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Review and submit');
    return me;
  }
  const problem = (status: number, code: string, detail: string) => ({
    status,
    contentType: 'application/problem+json',
    headers: {
      'access-control-allow-origin': new URL(WEB_SIGNED_IN_URL).origin,
    },
    body: JSON.stringify({
      type: 'about:blank',
      title: code,
      status,
      code,
      detail,
    }),
  });

  test('a submission refused because only a background write moved the version on is sent again and goes through (KC-24, REQ-SAV-001)', async ({
    page,
    request,
  }) => {
    const me = await atReview(page, request, 'bumped');
    await me.processed('bumped');
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(
      page.getByRole('heading', {
        level: 2,
        name: 'Thank you for sharing your story',
      }),
    ).toBeVisible();
    expect((await me.stories())[0].status).toBe('pending');
  });

  test('a submission refused again after the check said nothing changed asks to reload at once, with no second read (KC-24, REQ-SAV-001)', async ({
    page,
    request,
  }) => {
    const me = await atReview(page, request, 'twice');
    // Both submissions are refused as stale; only a background write moved the version on.
    await me.processed('twice');
    let submits = 0;
    await page.route(`${STUB_USER_URL}/v1/stories/twice/submit`, (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      submits++;
      if (submits === 1) return route.fallback(); // stale at the old version
      return route.fulfill({
        status: 412,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          type: 'about:blank',
          title: 'Precondition Failed',
          status: 412,
          code: 'stale_version',
        }),
      });
    });
    let reads = 0;
    await page.route(`${STUB_USER_URL}/v1/account/stories/twice`, (route) => {
      if (route.request().method() === 'GET' && submits > 0) reads++;
      return route.fallback();
    });
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(
      page.getByRole('main').getByRole('alert').filter({
        hasText:
          'This story was changed in another tab or window. Reload to see the latest version.',
      }),
    ).toBeVisible();
    expect(submits).toBe(2);
    expect(reads).toBe(1);
    expect((await me.stories())[0].status).toBe('editing');
  });

  test('a submission refused because the story changed in another tab asks to reload and submits nothing (REQ-SAV-001)', async ({
    page,
    request,
  }) => {
    const me = await atReview(page, request, 'changed');
    const [story] = await me.stories();
    await me.editElsewhere(story.id, story.version, { title: 'Other tab' });
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(
      page.getByRole('main').getByRole('alert').filter({
        hasText:
          'This story was changed in another tab or window. Reload to see the latest version.',
      }),
    ).toBeVisible();
    expect((await me.stories())[0]).toMatchObject({
      status: 'editing',
      title: 'Other tab',
    });
  });

  // Codex review of the share review polish, round 1: choosing themes again on Review clears
  // them, which autosaves; "Save Draft and Exit" shows that save. The empty Themes answer is
  // in the warning colour.
  test('themes changed at submit: “Save Draft and Exit” shows the save clearing them, and Themes reads “None chosen” as a warning', async ({
    page,
    request,
  }) => {
    const id = 'themes-again';
    await atReview(page, request, id);
    await page.route(`${STUB_USER_URL}/v1/stories/${id}/submit`, (route) =>
      route.fulfill(
        problem(
          400,
          'themes_changed',
          'Themes have changed, please choose again',
        ),
      ),
    );
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let arrived!: () => void;
    const arrival = new Promise<void>((r) => (arrived = r));
    await page.route(`${STUB_USER_URL}/v1/stories/${id}`, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      arrived();
      await held;
      return route.fallback();
    });
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await arrival;
    await expect(page.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await expect(
      page.getByRole('button', { name: 'Save Draft and Exit' }),
    ).toHaveCount(0);
    const none = page
      .locator('dt', { hasText: 'Themes' })
      .locator('xpath=..')
      .getByText('None chosen', { exact: true });
    await expect(none).toHaveClass(/\btext-warning\b/);
    release();
    await expect(
      page.getByRole('button', { name: 'Save Draft and Exit' }),
    ).toBeEnabled();
  });

  /** The submit reaches api-user and goes through; the browser gets `answer` instead. */
  const loseSubmitAnswer = (
    page: Page,
    id: string,
    answer: 'none' | 'truncated',
  ) => {
    let lost = false;
    return page.route(
      `${STUB_USER_URL}/v1/stories/${id}/submit`,
      async (route) => {
        if (lost) return route.fallback();
        lost = true;
        const response = await route.fetch();
        if (answer === 'none') return route.abort('connectionreset');
        // A 200 whose body is cut off: what was done can't be read from it.
        return route.fulfill({ response, body: '{"id":"' });
      },
    );
  };

  for (const [elsewhere, outcome] of [
    ['another tab changed the story', 'asks to reload and stays'],
    ['only a background write moved it on', 'leaves for My submissions'],
  ] as const) {
    test(`“Save Draft and Exit” replaying a submission refused because ${elsewhere}: it ${outcome} (KC-24, REQ-SAV-001)`, async ({
      page,
      request,
    }) => {
      const id = elsewhere.startsWith('another')
        ? 'replay-changed'
        : 'replay-bumped';
      const me = await atReview(page, request, id);
      // The submission never reaches api-user, and no answer comes back: it's kept, to replay.
      let lost = false;
      await page.route(`${STUB_USER_URL}/v1/stories/${id}/submit`, (route) => {
        if (lost) return route.fallback();
        lost = true;
        return route.abort('connectionreset');
      });
      await page.getByRole('button', { name: 'Submit for review' }).click();
      await expect(page.getByRole('main').getByRole('alert')).toContainText(
        'We couldn’t reach He Is Real.',
      );
      const [story] = await me.stories();
      if (elsewhere.startsWith('another')) {
        await me.editElsewhere(story.id, story.version, { title: 'Other tab' });
      } else {
        await me.processed(story.id);
      }

      // The kept submission is replayed at its version, and refused (412).
      await page.getByRole('button', { name: 'Save Draft and Exit' }).click();
      if (elsewhere.startsWith('another')) {
        await expect(
          page.getByRole('main').getByRole('alert').filter({
            hasText:
              'This story was changed in another tab or window. Reload to see the latest version.',
          }),
        ).toBeVisible();
        await expect(page).toHaveURL(/\/share/);
        expect((await me.stories())[0]).toMatchObject({
          status: 'editing',
          title: 'Other tab',
        });
      } else {
        await expect(page).toHaveURL(/\/my-submissions$/);
        expect((await me.stories())[0]).toMatchObject({
          status: 'editing',
          title: 'Almost there',
        });
      }
    });
  }

  // People never see error codes or backend state (Joel, 2026-11-09): whatever api-user answers
  // when something goes wrong on our side, web says only "Something went wrong. Please try again
  // later.", except a restart, which is named with when to try again (the next test).
  for (const failure of [
    {
      name: 'a server error',
      status: 500,
      body: {
        type: 'about:blank',
        title: 'Internal server error',
        status: 500,
        code: 'internal_failure',
        detail: 'Query failed: the database said no',
      },
    },
    // Technical 4xx answers are about our own request, not what the person sent (Codex review of
    // #206): they get the plain message too, never the API's words.
    {
      name: 'a missing If-Match',
      status: 428,
      body: {
        type: 'about:blank',
        title: 'Precondition required',
        status: 428,
        code: 'if_match_required',
        detail: 'This command needs If-Match with the story’s version',
      },
    },
    {
      name: 'a reused Idempotency-Key',
      status: 422,
      body: {
        type: 'about:blank',
        title: 'Unprocessable entity',
        status: 422,
        code: 'idempotency_key_reused',
        detail: 'Idempotency-Key was already used with a different request',
      },
    },
  ]) {
    test(`${failure.name} at submit shows only the plain message, never its code or state (REQ-ERR-001, REQ-ERR-002, REQ-ERR-003, REQ-ERR-008, REQ-ERR-017)`, async ({
      page,
      request,
    }) => {
      const id = `plain-${failure.status}`;
      await atReview(page, request, id);
      await page.route(`${STUB_USER_URL}/v1/stories/${id}/submit`, (route) =>
        route.fulfill({
          status: failure.status,
          contentType: 'application/problem+json',
          headers: {
            'access-control-allow-origin': new URL(WEB_SIGNED_IN_URL).origin,
          },
          body: JSON.stringify(failure.body),
        }),
      );
      await page.getByRole('button', { name: 'Submit for review' }).click();
      await expect(page.getByRole('main').getByRole('alert')).toHaveText(
        withReference(
          'Something went wrong. Please try again later. Your story is saved.',
        ),
      );
      const text = await page.locator('body').innerText();
      for (const hidden of [
        failure.body.code,
        failure.body.title,
        failure.body.detail,
        'restarting',
      ]) {
        expect(text).not.toContain(hidden);
      }
    });
  }

  // The one error web names (Joel, 2026-11-09: "reveal when compute is restarting with a count
  // down but for any other error it should be generic"): where the submit was, and at the bottom.
  test('the database restarting at submit is named, counted down, then “try again later” (REQ-ERR-008, REQ-ERR-020, REQ-ERR-021, REQ-ERR-024)', async ({
    page,
    request,
  }) => {
    const id = 'plain-restarting';
    // The countdown runs on this clock: frozen from the submit, so "about 2 minutes" (61 s,
    // rounded up) can't tick down to 1 before it's read.
    await page.clock.install();
    await atReview(page, request, id);
    const body = {
      type: 'about:blank',
      title: 'Service restarting',
      status: 503,
      code: 'service_restarting',
      detail:
        'Our compute is currently restarting. Please try again in a few minutes.',
      restartingSince: '2026-11-07T12:00:00.000Z',
      retryAfterSeconds: 61,
    };
    await page.route(`${STUB_USER_URL}/v1/stories/${id}/submit`, (route) =>
      route.fulfill({
        status: 503,
        contentType: 'application/problem+json',
        headers: {
          'access-control-allow-origin': new URL(WEB_SIGNED_IN_URL).origin,
          'retry-after': '61',
        },
        body: JSON.stringify(body),
      }),
    );
    await page.clock.pauseAt(Date.now() + 1_000);
    await page.getByRole('button', { name: 'Submit for review' }).click();
    const said = page.getByRole('main').getByRole('alert');
    const notice = page.locator('[data-restarting-notice]');
    const restarting = 'Our compute is currently restarting.';
    await expect(said).toHaveText(
      withReference(
        `${restarting} Please try again in about 2 minutes. Your story is saved.`,
      ),
    );
    await expect(notice).toHaveText(
      withReference(`${restarting} Please try again in about 2 minutes.`),
    );
    await page.clock.fastForward('00:02');
    await expect(said).toHaveText(
      withReference(
        `${restarting} Please try again in about 1 minute. Your story is saved.`,
      ),
    );
    await expect(notice).toHaveText(
      withReference(`${restarting} Please try again in about 1 minute.`),
    );
    // Run out: no "about 1 minute" floor, never 0.
    await page.clock.fastForward('01:00');
    await expect(said).toHaveText(
      withReference(
        `${restarting} Please try again later. Your story is saved.`,
      ),
    );
    await expect(notice).toHaveText(
      withReference(`${restarting} Please try again later.`),
    );
    const text = await page.locator('body').innerText();
    for (const hidden of [body.code, body.title]) {
      expect(text).not.toContain(hidden);
    }
  });

  test('a refusal of what the person sent still shows its own words (REQ-ERR-012, REQ-ERR-017)', async ({
    page,
    request,
  }) => {
    const id = 'plain-refusal';
    await atReview(page, request, id);
    const detail =
      'We couldn’t read that video file. Please upload it again, or try another file.';
    await page.route(`${STUB_USER_URL}/v1/stories/${id}/submit`, (route) =>
      route.fulfill({
        status: 409,
        contentType: 'application/problem+json',
        headers: {
          'access-control-allow-origin': new URL(WEB_SIGNED_IN_URL).origin,
        },
        body: JSON.stringify({
          type: 'about:blank',
          title: 'Conflict',
          status: 409,
          code: 'media_failed',
          detail,
        }),
      }),
    );
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      detail,
    );
    expect(await page.locator('body').innerText()).not.toContain(
      'media_failed',
    );
  });

  test('after a lost submit answer, Back and Review again replays the same submission (Codex #118 round 2; REQ-SAV-003)', async ({
    page,
    request,
  }) => {
    const me = await atReview(page, request, 'back');
    await loseSubmitAnswer(page, 'back', 'none');
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      'We couldn’t reach He Is Real. Check your internet connection and try again.',
    );
    expect((await me.stories())[0].status).toBe('pending');
    // Leaving Review and coming back, changing nothing, keeps the unresolved submission.
    await page.getByRole('button', { name: 'Back' }).click();
    await step(page, 'Add some details');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Review and submit');
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await step(page, 'Thank you for sharing your story');
  });

  test('after a lost submit answer, a reload shows the story was submitted (Codex #118 round 2)', async ({
    page,
    request,
  }) => {
    await atReview(page, request, 'reload');
    await loseSubmitAnswer(page, 'reload', 'none');
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      'We couldn’t reach He Is Real. Check your internet connection and try again.',
    );
    await page.goto(`${SHARE}?draft=reload`);
    await expect(
      page.getByRole('heading', {
        level: 2,
        name: 'Thank you for sharing your story',
      }),
    ).toBeVisible();
  });

  test('a submit answer cut off after its 200 is an unknown outcome: trying again replays it (Codex #118 round 2; REQ-SAV-003)', async ({
    page,
    request,
  }) => {
    const me = await atReview(page, request, 'cutoff');
    await loseSubmitAnswer(page, 'cutoff', 'truncated');
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      'Something went wrong. Please try again later.',
    );
    expect((await me.stories())[0].status).toBe('pending');
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await step(page, 'Thank you for sharing your story');
  });

  test('a draft over a newly lowered maximum is refused at submit, says the limit, and can be trimmed and submitted (Joel, 2026-10-30; REQ-SHR-042, REQ-SHR-043)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, {
      ...SIGNED_UP,
      testimony: 3,
      settings: { storyTextMax: 300 },
      stories: [
        {
          id: 'over',
          title: 'Written before the change',
          body: TEXT,
          primaryFormat: 'written',
          themeIds: ['hope'],
        },
      ],
    });
    expect(TEXT.length).toBeGreaterThan(300);
    await page.goto(SHARE);
    await page
      .getByRole('button', { name: 'Continue “Written before the change”' })
      .click();
    await step(page, 'Write your story');
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      'over the current limit of 300 characters',
    );
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      'longer than the current limit of 300 characters',
    );
    await page.getByRole('button', { name: 'Shorten it' }).click();
    await step(page, 'Write your story');
    // A first trim, still over: saved all the same, so it can be fixed bit by bit.
    await page.getByLabel('Your story').fill(TEXT.slice(0, 310));
    await saved(page);
    await page.getByLabel('Your story').fill(TEXT.slice(0, 250));
    await saved(page);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await step(page, 'Thank you for sharing your story');
    expect((await me.stories())[0].status).toBe('pending');
  });

  test('after a lost submit answer, going Back and typing shows “Thank you”, not an error (round 3)', async ({
    page,
    request,
  }) => {
    await atReview(page, request, 'typed');
    await loseSubmitAnswer(page, 'typed', 'none');
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      'We couldn’t reach He Is Real. Check your internet connection and try again.',
    );
    await page.getByRole('button', { name: 'Back' }).click();
    await step(page, 'Add some details');
    // The save is refused (the story was submitted): the page says so.
    await page.getByLabel(/Your first name/).fill('Sam');
    await expect(
      page.getByRole('heading', {
        level: 2,
        name: 'Thank you for sharing your story',
      }),
    ).toBeVisible();
  });

  test('after a lost submit answer whose key is gone, submitting again shows “Thank you” (round 3)', async ({
    page,
    request,
  }) => {
    await atReview(page, request, 'nokey');
    await loseSubmitAnswer(page, 'nokey', 'none');
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      'We couldn’t reach He Is Real. Check your internet connection and try again.',
    );
    // The kept submission is lost too (e.g. storage cleared): a new key, refused.
    await page.evaluate(() => {
      for (const k of Object.keys(window.sessionStorage)) {
        if (k.includes(':submit:')) window.sessionStorage.removeItem(k);
      }
    });
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await step(page, 'Thank you for sharing your story');
  });

  test('a draft that isn’t theirs says so and offers a new story', async ({
    page,
    request,
  }) => {
    await person(page, request, {
      ...SIGNED_UP,
      testimony: 3,
    });
    await page.goto(`${SHARE}?draft=someone-elses`);
    await expect(
      page.getByRole('heading', {
        level: 2,
        name: 'This draft isn’t available',
      }),
    ).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'Start a new story' }),
    ).toHaveAttribute('href', '/share');
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(
      0,
    );
  });

  for (const failed of [
    {
      name: 'no answer',
      said: 'We couldn’t reach He Is Real. Check your internet connection and try again.',
      fail: (route: Route) => route.abort('connectionrefused'),
    },
    {
      name: 'a server error',
      said: 'Something went wrong. Please try again later.',
      fail: (route: Route) =>
        route.fulfill({
          status: 500,
          contentType: 'application/problem+json',
          headers: {
            'access-control-allow-origin': new URL(WEB_SIGNED_IN_URL).origin,
          },
          body: JSON.stringify({
            type: 'about:blank',
            title: 'Internal server error',
            status: 500,
            code: 'internal_error',
          }),
        }),
    },
  ]) {
    test(`Continue on a draft that won’t open (${failed.name}) says so under that draft with its call’s reference, and Continue again opens it (REQ-SHR-168, REQ-ERR-008, REQ-ERR-010)`, async ({
      page,
      request,
    }) => {
      await person(page, request, {
        ...SIGNED_UP,
        testimony: 3,
        stories: [
          {
            id: 'wont-open',
            title: 'Not opening yet',
            body: TEXT,
            primaryFormat: 'written',
          },
        ],
      });
      await page.goto(SHARE);
      const read = `${STUB_USER_URL}/v1/account/stories/wont-open`;
      const traces: (string | undefined)[] = [];
      await page.route(read, (route) => {
        traces.push(route.request().headers()['traceparent']);
        return failed.fail(route);
      });
      const draft = page.getByRole('listitem').filter({
        hasText: 'Not opening yet',
      });
      const cont = draft.getByRole('button', {
        name: 'Continue “Not opening yet”',
      });
      // Each failure shows the reference its own call carried (REQ-ERR-010).
      for (const tries of [1, 2]) {
        await cont.click();
        await expect.poll(() => traces.length).toBe(tries);
        await expect(draft.getByRole('alert')).toHaveText(
          withReference(failed.said),
        );
        await expect(
          draft.getByRole('alert').locator('[data-reference-value]'),
        ).toHaveText(referenceOfTrace(traces[tries - 1]));
        // The list stays; nothing else is said.
        await expect(
          page.getByRole('heading', { name: 'Your drafts' }),
        ).toBeVisible();
        await expect(page.getByRole('main').getByRole('alert')).toHaveCount(1);
      }

      await page.unroute(read);
      await cont.click();
      await step(page, 'Write your story');
      await expect(page.getByLabel('Title')).toHaveValue('Not opening yet');
    });
  }

  test('“Share my …” while the open draft’s last changes haven’t reached us: tried again quietly, three tries in all with autosave’s, then the new story’s first step says so with the call’s reference, and Try again sends them; closing the page asks first until it has (REQ-SHR-169, REQ-SHR-170, REQ-ERR-010, REQ-ERR-033, REQ-ERR-034, REQ-SAV-008)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, {
      ...SIGNED_UP,
      testimony: 3,
      stories: [
        {
          id: 'unsent',
          title: 'Words on the way',
          body: TEXT,
          primaryFormat: 'written',
        },
      ],
    });
    await page.goto(SHARE);
    await page
      .getByRole('button', { name: 'Continue “Words on the way”' })
      .click();
    await step(page, 'Write your story');
    const save = `${STUB_USER_URL}/v1/stories/unsent`;
    const traces: (string | undefined)[] = [];
    await page.route(save, (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      traces.push(route.request().headers()['traceparent']);
      return route.abort('connectionrefused');
    });
    await page.getByLabel('Your story').fill(`${TEXT}And then.`);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'offline',
    );
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'Prepare your story');
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'How would you like to share?');
    const before = traces.length;

    await page.getByRole('button', { name: 'Write my story' }).click();
    await step(page, 'Prepare your story');
    const notice = page.locator('[data-unsent]');
    await expect(notice).toContainText(
      'Your last changes to your draft haven’t been saved yet.',
    );
    // The reference is the last quiet try's own (REQ-ERR-010).
    const reference = notice.locator('[data-reference-value]');
    await expect(reference).toHaveText(referenceOfTrace(traces.at(-1)));
    // Never the story's title or words (REQ-ERR-032).
    await expect(notice).not.toContainText('Words on the way');
    await expect(notice).not.toContainText('And then.');
    // Autosave's try is the first of the three.
    expect(before).toBe(1);
    expect(traces.length).toBe(3);
    expect((await me.stories())[0].body).toBe(TEXT);

    // Try again failing too: the notice stays, with that try's reference.
    await notice.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => traces.length).toBe(4);
    await expect(reference).toHaveText(referenceOfTrace(traces.at(-1)));
    await expect(notice).toBeVisible();
    // That draft's words aren't saved: closing the page asks first (REQ-SAV-008).
    expect(await closeAsks(page)).toBe('beforeunload');
    await expect(notice).toBeVisible();

    await page.unroute(save);
    await notice.getByRole('button', { name: 'Try again' }).click();
    await expect(notice).toHaveCount(0);
    expect((await me.stories())[0].body).toBe(`${TEXT}And then.`);
    // The new story carries on where it was.
    await page.getByRole('button', { name: 'Start writing' }).click();
    await step(page, 'Write your story');
    await expect(page.getByLabel('Title')).toHaveValue('');
    // Everything saved: closing the page asks nothing.
    expect(await closeAsks(page)).toBeNull();
  });

  /**
   * Draft "unsent" open with "And then." typed and every save of it failing, then "Write my
   * story": the new story's first step shows the unsent notice (REQ-SHR-170). Its save address
   * is routed no more.
   */
  async function unsentNotice(page: Page, request: APIRequestContext) {
    const me = await person(page, request, {
      ...SIGNED_UP,
      testimony: 3,
      stories: [
        {
          id: 'unsent',
          title: 'Words on the way',
          body: TEXT,
          primaryFormat: 'written',
        },
      ],
    });
    await page.goto(SHARE);
    await page
      .getByRole('button', { name: 'Continue “Words on the way”' })
      .click();
    await step(page, 'Write your story');
    const save = `${STUB_USER_URL}/v1/stories/unsent`;
    await page.route(save, (route) =>
      route.request().method() === 'PATCH'
        ? route.abort('connectionrefused')
        : route.fallback(),
    );
    await page.getByLabel('Your story').fill(`${TEXT}And then.`);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'offline',
    );
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'Prepare your story');
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'How would you like to share?');
    await page.getByRole('button', { name: 'Write my story' }).click();
    await step(page, 'Prepare your story');
    const notice = page.locator('[data-unsent]');
    await expect(notice).toContainText('haven’t been saved yet');
    await page.unroute(save);
    return { me, notice, save };
  }

  test('“Share my …” while the server holds its answers: the new story shows within the quiet tries’ 10 seconds with the notice and the stopped call’s reference, neither being back online nor the late answer starts a second save, and Try again then asks to reload (REQ-SHR-169, REQ-SHR-170, REQ-ERR-010, REQ-SAV-001, REQ-SAV-007)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, {
      ...SIGNED_UP,
      testimony: 3,
      stories: [
        {
          id: 'unsent',
          title: 'Words on the way',
          body: TEXT,
          primaryFormat: 'written',
        },
      ],
    });
    await page.clock.install();
    await page.goto(SHARE);
    await page
      .getByRole('button', { name: 'Continue “Words on the way”' })
      .click();
    await step(page, 'Write your story');
    // Every save reaches the server, but its answer is held until released.
    const save = `${STUB_USER_URL}/v1/stories/unsent`;
    const traces: (string | undefined)[] = [];
    let holding = true;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route(save, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      traces.push(route.request().headers()['traceparent']);
      const response = await route.fetch();
      if (holding) await held;
      // The page may have stopped waiting for it.
      await route.fulfill({ response }).catch(() => undefined);
    });
    await page.getByLabel('Your story').fill(`${TEXT}And then.`);
    await expect.poll(() => traces.length).toBe(1);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'Prepare your story');
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'How would you like to share?');

    // Back online while that try waits (REQ-SAV-007): it is still the draft's one save.
    await pressAndWait(
      page,
      page.getByRole('button', { name: 'Write my story' }),
      () => page.evaluate(() => window.dispatchEvent(new Event('online'))),
    );
    const notice = page.locator('[data-unsent]');
    await expect(notice).toContainText(
      'Your last changes to your draft haven’t been saved yet.',
    );
    // The call stopped at the time limit counts as no answer, with its own reference.
    expect(traces).toHaveLength(1);
    await expect(notice.locator('[data-reference-value]')).toHaveText(
      referenceOfTrace(traces[0]),
    );

    // The late answer: no second save, no conflict.
    holding = false;
    release();
    const tryAgain = notice.getByRole('button', { name: 'Try again' });
    await expect(tryAgain).toBeEnabled();
    await expect(notice).toContainText('haven’t been saved yet');
    expect(traces).toHaveLength(1);

    // The stopped call got there, so the story moved on: Try again's save is refused and, as
    // for any refusal, the notice asks to reload; nothing more is sent (REQ-SAV-001).
    await tryAgain.click();
    await expect(notice).toContainText(
      'This story was changed in another tab or window. Reload to see the latest version.',
    );
    await expect(notice.getByRole('button', { name: 'Try again' })).toHaveCount(
      0,
    );
    expect(traces).toHaveLength(2);
    expect((await me.stories())[0]).toMatchObject({
      title: 'Words on the way',
      body: `${TEXT}And then.`,
    });
    await notice.getByRole('button', { name: 'Reload' }).click();
    await expect(notice).toHaveCount(0);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page
      .getByRole('button', { name: 'Continue “Words on the way”' })
      .click();
    await step(page, 'Write your story');
    await expect(field(page, 'Your story')).toHaveValue(`${TEXT}And then.`);
    expect(traces).toHaveLength(2);
  });

  test('“Share my …” while the open draft’s save is on its way and the browser comes back online: that save getting no answer before the 10 seconds is one of the three quiet tries, back online’s resend another, so three saves are sent in all (REQ-SHR-169, REQ-SHR-170, REQ-SAV-007, REQ-ERR-033)', async ({
    page,
    request,
  }) => {
    await person(page, request, {
      ...SIGNED_UP,
      testimony: 3,
      stories: [
        {
          id: 'unsent',
          title: 'Words on the way',
          body: TEXT,
          primaryFormat: 'written',
        },
      ],
    });
    await page.goto(SHARE);
    await page
      .getByRole('button', { name: 'Continue “Words on the way”' })
      .click();
    await step(page, 'Write your story');
    // The first save waits until released, then gets no answer; every later one fails at once.
    const save = `${STUB_USER_URL}/v1/stories/unsent`;
    const traces: (string | undefined)[] = [];
    let fail!: () => void;
    const failing = new Promise<void>((r) => (fail = r));
    await page.route(save, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      traces.push(route.request().headers()['traceparent']);
      if (traces.length === 1) await failing;
      return route.abort('connectionrefused');
    });
    await page.getByLabel('Your story').fill(`${TEXT}And then.`);
    await expect.poll(() => traces.length).toBe(1);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'Prepare your story');
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'How would you like to share?');

    await page.getByRole('button', { name: 'Write my story' }).click();
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    fail();
    await step(page, 'Prepare your story');
    const notice = page.locator('[data-unsent]');
    await expect(notice).toContainText(
      'Your last changes to your draft haven’t been saved yet.',
    );
    await expect(notice.locator('[data-reference-value]')).toHaveText(
      referenceOfTrace(traces.at(-1)),
    );
    expect(traces).toHaveLength(3);
  });

  test('carrying on a draft whose Try again is still under way waits for it, “Write my story” again starts no second save of it, and what is typed after is kept through a reload (REQ-SHR-034, REQ-SHR-170)', async ({
    page,
    request,
  }) => {
    const { me, notice, save } = await unsentNotice(page, request);
    // The Try again's save reaches the server, but its answer is held.
    let patches = 0;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route(save, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      patches++;
      const response = await route.fetch();
      if (patches === 1) await held;
      return route.fulfill({ response });
    });
    await notice.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => patches).toBe(1);

    // Back and "Write my story" again: the notice shows its Try again still under way, and no
    // second save of that draft can start alongside it.
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'How would you like to share?');
    await page.getByRole('button', { name: 'Write my story' }).click();
    await step(page, 'Prepare your story');
    await expect(
      notice.getByRole('button', { name: 'Try again' }),
    ).toBeDisabled();
    expect(patches).toBe(1);

    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'How would you like to share?');
    await page
      .getByRole('button', { name: 'Continue “Words on the way”' })
      .click();
    // No second save alongside the one under way.
    await expect.poll(() => patches).toBe(1);
    release();
    await step(page, 'Write your story');
    const words = page.getByLabel('Your story');
    await expect(words).toHaveValue(`${TEXT}And then.`);
    await words.fill(`${TEXT}And then.And more.`);
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'saved',
    );
    expect((await me.stories())[0].body).toBe(`${TEXT}And then.And more.`);

    // The page comes back to the draft it had open.
    await page.reload();
    await expect(page.getByLabel('Your story')).toHaveValue(
      `${TEXT}And then.And more.`,
    );
  });

  test('Try again on the unsent notice for a draft changed in another tab asks to reload, sends nothing more, and Reload keeps the new story and this tab’s words under “Your unsaved changes” (REQ-SAV-001, REQ-SAV-006, REQ-ERR-016, REQ-SHR-170)', async ({
    page,
    request,
  }) => {
    const { me, notice, save } = await unsentNotice(page, request);
    const [story] = await me.stories();
    await me.editElsewhere(story.id, story.version, { title: 'Other tab' });
    let patches = 0;
    await page.route(save, (route) => {
      if (route.request().method() === 'PATCH') patches++;
      return route.fallback();
    });

    await notice.getByRole('button', { name: 'Try again' }).click();
    await expect(notice).toContainText(
      'This story was changed in another tab or window. Reload to see the latest version.',
    );
    await expect(notice.getByRole('button', { name: 'Try again' })).toHaveCount(
      0,
    );
    expect(patches).toBe(1);
    // Nothing merged or overwritten.
    expect((await me.stories())[0]).toMatchObject({
      title: 'Other tab',
      body: TEXT,
    });
    // It stays: working on the new story sends nothing for that draft.
    await page.getByRole('button', { name: 'Start writing' }).click();
    await step(page, 'Write your story');
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'Prepare your story');
    await expect(notice).toContainText('Reload to see the latest version.');
    expect(patches).toBe(1);

    // Reload drops this tab's unsent changes; the new story stays.
    await notice.getByRole('button', { name: 'Reload' }).click();
    await expect(notice).toHaveCount(0);
    await expect(
      page.getByRole('heading', { name: 'Prepare your story' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByRole('button', { name: 'Continue “Other tab”' }).click();
    await step(page, 'Write your story');
    await expect(field(page, 'Title')).toHaveValue('Other tab');
    await expect(field(page, 'Your story')).toHaveValue(TEXT);
    // This tab's unsaved words wait under "Your unsaved changes", never saved by themselves.
    await expect(unsavedPanel(page)).toContainText(`${TEXT}And then.`);
    expect(patches).toBe(1);
  });

  test('Try again on the unsent notice for a draft changed in another tab whose check can’t be read still asks to reload, with that read’s message and reference, sends nothing more, and Reload keeps this tab’s words under “Your unsaved changes” (REQ-SAV-001, REQ-SAV-006, REQ-ERR-010, REQ-ERR-016, REQ-SHR-170)', async ({
    page,
    request,
  }) => {
    const { me, notice, save } = await unsentNotice(page, request);
    const [story] = await me.stories();
    await me.editElsewhere(story.id, story.version, { title: 'Other tab' });
    let patches = 0;
    await page.route(save, (route) => {
      if (route.request().method() === 'PATCH') patches++;
      return route.fallback();
    });
    // The one check after the refused save (KC-24) gets a server error.
    const read = `${STUB_USER_URL}/v1/account/stories/unsent`;
    const traces: (string | undefined)[] = [];
    await page.route(read, (route) => {
      traces.push(route.request().headers()['traceparent']);
      return route.fulfill({
        status: 500,
        contentType: 'application/problem+json',
        headers: {
          'access-control-allow-origin': new URL(WEB_SIGNED_IN_URL).origin,
        },
        body: JSON.stringify({
          type: 'about:blank',
          title: 'Internal server error',
          status: 500,
          code: 'internal_error',
        }),
      });
    });

    await notice.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => traces.length).toBe(1);
    await expect(notice).toContainText(
      'This story was changed in another tab or window. Reload to see the latest version.',
    );
    await expect(notice).toContainText(
      'Something went wrong. Please try again later.',
    );
    await expect(notice.locator('[data-reference-value]')).toHaveText(
      referenceOfTrace(traces[0]),
    );
    await expect(notice.getByRole('button', { name: 'Reload' })).toBeVisible();
    await expect(notice.getByRole('button', { name: 'Try again' })).toHaveCount(
      0,
    );
    expect(patches).toBe(1);
    // It stays: working on the new story sends nothing for that draft.
    await page.getByRole('button', { name: 'Start writing' }).click();
    await step(page, 'Write your story');
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await step(page, 'Prepare your story');
    await expect(notice).toContainText('Reload to see the latest version.');
    expect(patches).toBe(1);
    expect((await me.stories())[0]).toMatchObject({
      title: 'Other tab',
      body: TEXT,
    });

    // Reload drops this tab's unsent changes; the new story stays.
    await page.unroute(read);
    await notice.getByRole('button', { name: 'Reload' }).click();
    await expect(notice).toHaveCount(0);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByRole('button', { name: 'Continue “Other tab”' }).click();
    await step(page, 'Write your story');
    await expect(field(page, 'Your story')).toHaveValue(TEXT);
    await expect(unsavedPanel(page)).toContainText(`${TEXT}And then.`);
    expect(patches).toBe(1);
  });

  /**
   * Every read of draft "unsent" (the one check after a refused save, KC-24) gets a server error,
   * after `wait` milliseconds; returns each read's trace header.
   */
  async function failingRead(page: Page, wait = 0) {
    const traces: (string | undefined)[] = [];
    await page.route(
      `${STUB_USER_URL}/v1/account/stories/unsent`,
      async (route) => {
        traces.push(route.request().headers()['traceparent']);
        if (wait) await new Promise((r) => setTimeout(r, wait));
        return route
          .fulfill({
            status: 500,
            contentType: 'application/problem+json',
            headers: {
              'access-control-allow-origin': new URL(WEB_SIGNED_IN_URL).origin,
            },
            body: JSON.stringify({
              type: 'about:blank',
              title: 'Internal server error',
              status: 500,
              code: 'internal_error',
            }),
          })
          .catch(() => undefined);
      },
    );
    return traces;
  }

  for (const late of [false, true]) {
    test(`“Share my …” whose quiet save is refused as changed in another tab and whose check can’t be read${late ? ' until after the 10 seconds' : ''}: the new story’s notice asks to reload with that read’s message and reference (REQ-SAV-001, REQ-ERR-010, REQ-ERR-016, REQ-SHR-169, REQ-SHR-170)`, async ({
      page,
      request,
    }) => {
      const me = await person(page, request, {
        ...SIGNED_UP,
        testimony: 3,
        stories: [
          {
            id: 'unsent',
            title: 'Words on the way',
            body: TEXT,
            primaryFormat: 'written',
          },
        ],
      });
      await page.goto(SHARE);
      await page
        .getByRole('button', { name: 'Continue “Words on the way”' })
        .click();
      await step(page, 'Write your story');
      const save = `${STUB_USER_URL}/v1/stories/unsent`;
      await page.route(save, (route) =>
        route.request().method() === 'PATCH'
          ? route.abort('connectionrefused')
          : route.fallback(),
      );
      await page.getByLabel('Your story').fill(`${TEXT}And then.`);
      await expect(page.locator('[data-save-state]')).toHaveAttribute(
        'data-save-state',
        'offline',
      );
      const [story] = await me.stories();
      await me.editElsewhere(story.id, story.version, { title: 'Other tab' });
      await page.unroute(save);
      let patches = 0;
      await page.route(save, (route) => {
        if (route.request().method() === 'PATCH') patches++;
        return route.fallback();
      });
      const traces = await failingRead(page, late ? 12_000 : 0);
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await step(page, 'Prepare your story');
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await step(page, 'How would you like to share?');

      await page.getByRole('button', { name: 'Write my story' }).click();
      await expect(
        page.getByRole('heading', { name: 'Prepare your story' }),
      ).toBeVisible({ timeout: 14_000 });
      const notice = page.locator('[data-unsent]');
      await expect(notice).toContainText(
        'This story was changed in another tab or window. Reload to see the latest version.',
        { timeout: 10_000 },
      );
      await expect(notice).toContainText(
        'Something went wrong. Please try again later.',
      );
      expect(traces).toHaveLength(1);
      await expect(notice.locator('[data-reference-value]')).toHaveText(
        referenceOfTrace(traces[0]),
      );
      await expect(
        notice.getByRole('button', { name: 'Try again' }),
      ).toHaveCount(0);
      expect(patches).toBe(1);
      expect((await me.stories())[0]).toMatchObject({
        title: 'Other tab',
        body: TEXT,
      });
    });
  }

  for (const ended of ['before', 'after'] as const) {
    test(`“Share my …” after the open draft’s save was refused as changed in another tab and its check’s read failed ${ended} “Share my …”: the new story’s notice asks to reload with that read’s message and reference (REQ-SAV-001, REQ-ERR-010, REQ-ERR-016, REQ-SHR-170)`, async ({
      page,
      request,
    }) => {
      const me = await person(page, request, {
        ...SIGNED_UP,
        testimony: 3,
        stories: [
          {
            id: 'unsent',
            title: 'Words on the way',
            body: TEXT,
            primaryFormat: 'written',
          },
        ],
      });
      await page.goto(SHARE);
      await page
        .getByRole('button', { name: 'Continue “Words on the way”' })
        .click();
      await step(page, 'Write your story');
      const [story] = await me.stories();
      await me.editElsewhere(story.id, story.version, { title: 'Other tab' });
      const save = `${STUB_USER_URL}/v1/stories/unsent`;
      let patches = 0;
      await page.route(save, (route) => {
        if (route.request().method() === 'PATCH') patches++;
        return route.fallback();
      });
      // The read answers at once, or only once the new story's notice shows.
      const traces = await failingRead(page, ended === 'before' ? 0 : 4_000);
      await page.getByLabel('Your story').fill(`${TEXT}And then.`);
      await expect.poll(() => traces.length).toBe(1);
      if (ended === 'before') {
        // The open draft asks to reload with the read's message and reference (REQ-ERR-016).
        await expect(askedToReload(page)).toContainText(
          'Something went wrong. Please try again later.',
        );
        await expect(
          askedToReload(page).locator('[data-reference-value]'),
        ).toHaveText(referenceOfTrace(traces[0]));
      }
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await step(page, 'Prepare your story');
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await step(page, 'How would you like to share?');
      await page.getByRole('button', { name: 'Write my story' }).click();
      await step(page, 'Prepare your story');

      const notice = page.locator('[data-unsent]');
      await expect(notice).toContainText(
        'This story was changed in another tab or window. Reload to see the latest version.',
      );
      await expect(notice).toContainText(
        'Something went wrong. Please try again later.',
        { timeout: 10_000 },
      );
      await expect(notice.locator('[data-reference-value]')).toHaveText(
        referenceOfTrace(traces[0]),
      );
      await expect(
        notice.getByRole('button', { name: 'Try again' }),
      ).toHaveCount(0);
      expect(traces).toHaveLength(1);
      expect(patches).toBe(1);
      expect((await me.stories())[0]).toMatchObject({
        title: 'Other tab',
        body: TEXT,
      });
    });
  }

  test('clearing the title to rewrite it shows a calm hint, not an error', async ({
    page,
    request,
  }) => {
    await person(page, request, SIGNED_UP);
    await toWrite(page);
    await page.getByLabel('Title').fill('First go');
    await page.getByLabel('Your story').fill(TEXT);
    await saved(page);
    await page.getByLabel('Title').fill('');
    await expect(page.locator('[data-save-state]')).toHaveAttribute(
      'data-save-state',
      'unsaved',
    );
    await expect(page.getByText(/aren’t valid/)).toHaveCount(0);
    await page.getByLabel('Title').fill('Second go');
    await saved(page);
  });

  // Plan 4e: the testimony consent before the first story (one box, the privacy notice beside it,
  // nothing stored before), what changed for someone on an older version, a stale agree, and the
  // optional social media sharing box at the end of the upload.
  test('the testimony consent comes first: one box, the privacy notice beside it, and nothing is stored before agreeing (REQ-CON-012, REQ-CON-015, REQ-CON-016, REQ-CON-052)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await page.goto(SHARE);
    await page.getByRole('button', { name: 'Write my story' }).click();
    await step(page, 'Your story and your data');
    const consent = page.locator('[data-agreement="testimony-consent"]');
    await expect(consent).toHaveAttribute('data-agreement-version', '3');
    // Folded until opened, then the whole text.
    const text = consent.locator('[data-legal-document="testimony-consent"]');
    await expect(text).toBeHidden();
    await consent.getByText('Read the testimony consent (version 3)').click();
    await expect(text).toContainText(
      'store, review and publish every story you submit',
    );
    await expect(
      page.getByRole('main').getByRole('link', { name: 'privacy notice' }),
    ).toHaveAttribute('href', '/privacy');
    // One box, unticked; Continue without it stores and sends nothing.
    await expect(consent.getByRole('checkbox')).toHaveCount(1);
    await expect(consent.getByRole('checkbox')).not.toBeChecked();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(consent.getByText('Tick the box to continue.')).toBeVisible();
    await expect(consent.getByRole('checkbox')).toBeFocused();
    expect(await me.agreed()).toEqual([]);
    expect(await me.stories()).toEqual([]);
    await tickStoryBoxes(page);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Prepare your story');
    expect(await me.agreed()).toEqual([
      { document: 'testimony-consent', version: 3 },
      { document: 'sharing-principles', version: 1 },
    ]);
  });

  test('the sharing principles are asked for beside the testimony consent: a second unticked box, and Continue needs both (REQ-CON-012, REQ-CON-052, REQ-CON-061)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, SIGNED_UP);
    await page.goto(SHARE);
    await page.getByRole('button', { name: 'Write my story' }).click();
    await step(page, 'Your story and your data');
    // Under the testimony consent, in the same step.
    await expect(page.locator('[data-agreement]')).toHaveCount(2);
    const principles = page.locator('[data-agreement]').last();
    await expect(principles).toHaveAttribute(
      'data-agreement',
      'sharing-principles',
    );
    await expect(principles).toHaveAttribute('data-agreement-version', '1');
    const text = principles.locator(
      '[data-legal-document="sharing-principles"]',
    );
    await expect(text).toBeHidden();
    await principles
      .getByText('Read the sharing principles (version 1)')
      .click();
    await expect(text).toContainText('Biblical Integrity');
    await expect(principles.getByRole('checkbox')).not.toBeChecked();
    await tick(page, STORY_BOXES.consent);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(
      principles.getByText('Tick the box to continue.'),
    ).toBeVisible();
    await expect(principles.getByRole('checkbox')).toBeFocused();
    expect(await me.agreed()).toEqual([]);
    expect(await me.stories()).toEqual([]);
    await tick(page, STORY_BOXES.principles);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Prepare your story');
    expect(await me.agreed()).toEqual([
      { document: 'testimony-consent', version: 3 },
      { document: 'sharing-principles', version: 1 },
    ]);
  });

  test('someone already on the latest testimony consent is asked only for the sharing principles (REQ-CON-012, REQ-CON-061)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, {
      ...SIGNED_UP,
      testimony: 3,
      principles: null,
    });
    await page.goto(SHARE);
    await page.getByRole('button', { name: 'Write my story' }).click();
    await step(page, 'Our sharing principles');
    await expect(page.locator('[data-agreement]')).toHaveCount(1);
    await tick(page, STORY_BOXES.principles);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Prepare your story');
    expect(await me.agreed()).toEqual([
      { document: 'sharing-principles', version: 1 },
    ]);
  });

  test('newer sharing principles saved while reading them: the testimony consent stays ticked, and only the principles are read again (REQ-CON-018, REQ-CON-056, REQ-CON-061)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, {
      ...SIGNED_UP,
      staleOnce: ['sharing-principles'],
    });
    await page.goto(SHARE);
    await page.getByRole('button', { name: 'Write my story' }).click();
    await step(page, 'Your story and your data');
    await tickStoryBoxes(page);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    const popUp = page.getByRole('dialog', {
      name: 'Our sharing principles have changed',
    });
    await expect(popUp).toContainText(
      'We updated the sharing principles while you were reading. Please read version 1, then tick the box to agree.',
    );
    await popUp.getByRole('button', { name: 'OK' }).click();
    await expect(popUp).toBeHidden();
    const box = (document: string) =>
      page.locator(`[data-agreement="${document}"]`).getByRole('checkbox');
    await expect(box('sharing-principles')).not.toBeChecked();
    await expect(box('testimony-consent')).toBeChecked();
    await tick(page, STORY_BOXES.principles);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Prepare your story');
    expect((await me.agreed()).at(-1)).toEqual({
      document: 'sharing-principles',
      version: 1,
    });
  });

  test('someone on an older testimony consent sees everything that changed since their version, then agrees to the latest (REQ-CON-023)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, { ...SIGNED_UP, testimony: 1 });
    await page.goto(SHARE);
    await page.getByRole('button', { name: 'Write my story' }).click();
    await step(page, 'Our testimony consent has changed');
    await expect(page.getByRole('main')).toContainText(
      'You agreed to version 1 on 26 Oct 2026. Please agree to version 3 to carry on.',
    );
    // Opened, the full version 3; the switch, off at first, shows what changed instead.
    await page.getByText('Read the testimony consent (version 3)').click();
    const text = page.locator('[data-legal-document="testimony-consent"]');
    await expect(text).toContainText('Who sees it');
    const changes = page.getByRole('switch', {
      name: 'Show what changed since version 1',
    });
    await expect(changes).toHaveAttribute('aria-checked', 'false');
    await changes.click();
    await expect(text).toHaveCount(0);
    // One redline from version 1 to 3: version 2's change and version 3's together.
    const redline = page.locator('[data-redline]');
    await expect(redline.locator('ins')).toHaveText([
      '[added: , review]',
      '[added: , from your profile]',
    ]);
    // Unchanged sections fold, and so do the unchanged paragraphs of a changed one.
    await expect(redline.locator('[data-redline-fold]')).toHaveText([
      '⋯ 1 unchanged section ⋯',
      '⋯ 3 unchanged paragraphs ⋯',
      '⋯ 1 unchanged section ⋯',
      '⋯ 2 unchanged paragraphs ⋯',
    ]);
    await changes.click();
    await expect(text).toContainText('Who sees it');
    await tick(page, /I agree to version 3 of the testimony consent/);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Prepare your story');
    expect(await me.agreed()).toEqual([
      { document: 'testimony-consent', version: 3 },
    ]);
  });

  test('a newer version saved while reading it the first time is not agreed to: the step starts again with a pop-up saying so (REQ-CON-018, REQ-CON-056)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request, {
      ...SIGNED_UP,
      staleOnce: ['testimony-consent'],
    });
    await page.goto(SHARE);
    await page.getByRole('button', { name: 'Write my story' }).click();
    await step(page, 'Your story and your data');
    await page.getByText('Read the testimony consent (version 3)').click();
    await tickStoryBoxes(page);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    const popUp = page.getByRole('dialog', {
      name: 'Our testimony consent has changed',
    });
    await expect(popUp).toContainText(
      'We updated the testimony consent while you were reading. Please read version 3, then tick the box to agree.',
    );
    await popUp.getByRole('button', { name: 'OK' }).click();
    await expect(popUp).toBeHidden();
    // A fresh step: the same step, folded, no switch, unticked, and no inline message.
    await expect(
      page.getByRole('heading', { name: 'Your story and your data' }),
    ).toBeVisible();
    const consent = page.locator('[data-agreement="testimony-consent"]');
    await expect(consent.locator('[data-folded-text]')).not.toHaveAttribute(
      'open',
    );
    await expect(consent.locator('[data-folded-text] summary')).toBeFocused();
    await expect(page.locator('[data-agreement-problem]')).toHaveCount(0);
    await expect(consent.getByRole('checkbox')).not.toBeChecked();
    await page.getByText('Read the testimony consent (version 3)').click();
    await expect(page.getByRole('switch')).toHaveCount(0);
    // Sent once, and not again on its own.
    expect(await me.agreed()).toHaveLength(1);
    await tick(page, STORY_BOXES.consent);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Prepare your story');
    expect(await me.agreed()).toEqual([
      { document: 'testimony-consent', version: 3 },
      { document: 'testimony-consent', version: 3 },
      { document: 'sharing-principles', version: 1 },
    ]);
  });

  test('the social media sharing box is offered unticked at the end, its text folded until opened and naming every platform, and nothing is shared without it (REQ-CON-013, REQ-CON-015, REQ-CON-016, REQ-CON-055, REQ-SHR-142)', async ({
    page,
    request,
  }) => {
    const me = await atReview(page, request, 'unshared');
    const box = page.locator('[data-sharing-box]');
    await expect(box).toHaveAttribute('data-sharing-box', '1');
    const text = box.locator(
      '[data-legal-document="social-media-sharing-consent"]',
    );
    await expect(text).toBeHidden();
    await expect(box.getByRole('checkbox')).toHaveAccessibleName(
      /as set out in the sharing consent\./,
    );
    await box.getByText('Read the sharing consent (version 1)').click();
    await expect(text).toBeVisible();
    await expect(box.getByRole('switch')).toHaveCount(0);
    // In a box at most half the screen high, scrolling inside itself (REQ-CON-055).
    await expect(text).toHaveAttribute('tabindex', '0');
    expect((await text.boundingBox())!.height).toBeLessThanOrEqual(
      page.viewportSize()!.height / 2 + 1,
    );
    for (const platform of [
      'YouTube',
      'Instagram',
      'TikTok',
      'Facebook',
      'WhatsApp',
    ])
      await expect(text).toContainText(platform);
    await expect(box.getByRole('checkbox')).not.toBeChecked();
    await expect(
      box.getByRole('link', { name: 'privacy notice' }),
    ).toHaveAttribute('href', '/privacy');
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await step(page, 'Thank you for sharing your story');
    expect(await me.stories()).toMatchObject([
      { status: 'pending', socialMediaSharingConsent: null },
    ]);
  });

  test('ticked, the sharing consent’s version goes with the submission (REQ-CON-013)', async ({
    page,
    request,
  }) => {
    const me = await atReview(page, request, 'shared');
    // The whole line is pressable: pressing the words ticks the box.
    const box = page.locator('[data-sharing-box]').getByRole('checkbox');
    await page
      .getByText(
        'I agree to He Is Real Today sharing this story on social media',
      )
      .click();
    await expect(box).toBeChecked();
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await step(page, 'Thank you for sharing your story');
    expect(await me.stories()).toMatchObject([
      { status: 'pending', socialMediaSharingConsent: { version: 1 } },
    ]);
  });

  test('a newer sharing consent saved meanwhile keeps the draft, shows the latest and asks again, never resending the old version (REQ-CON-027, REQ-SHR-142, REQ-SHR-143)', async ({
    page,
    request,
  }) => {
    const me = await atReview(page, request, 'stale', {
      staleOnce: ['social-media-sharing-consent'],
    });
    const box = page.locator('[data-sharing-box]');
    await box.getByText('Read the sharing consent (version 1)').click();
    await expect(box.locator('[data-folded-text]')).toHaveAttribute('open');
    await tick(page, /sharing this story on social media/);
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      'We updated the social media sharing consent while you were writing, so your story wasn’t submitted yet. It’s saved. Tick the box again if you agree to version 1, and submit.',
    );
    await expect(box.getByRole('checkbox')).not.toBeChecked();
    await expect(box.locator('[data-folded-text]')).not.toHaveAttribute('open');
    expect(await me.stories()).toMatchObject([
      {
        status: 'editing',
        title: 'Almost there',
        socialMediaSharingConsent: null,
      },
    ]);
    await tick(page, /sharing this story on social media/);
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await step(page, 'Thank you for sharing your story');
    expect(await me.stories()).toMatchObject([
      { status: 'pending', socialMediaSharingConsent: { version: 1 } },
    ]);
  });

  // The newer sharing consent is read again from web's own `GET /agreement-texts`.
  const sharingTexts = (url: URL) =>
    url.pathname === '/agreement-texts' &&
    url.searchParams.get('document') === 'social-media-sharing-consent';

  test('a newer sharing consent that can’t be read again for no answer says so, with that call’s reference; submitting again reads it again, shows it and submits at that version (REQ-ERR-005, REQ-ERR-006, REQ-ERR-010, REQ-SHR-143)', async ({
    page,
    request,
  }) => {
    // Version 2 was saved meanwhile: the old version 1 is refused at every submission.
    const me = await atReview(page, request, 'stale-no-answer', {
      sharingLatest: 2,
    });
    const reads: Request[] = [];
    await page.route(sharingTexts, async (route) => {
      reads.push(route.request());
      if (reads.length === 1) return route.abort('internetdisconnected');
      // Read through web's route; the fixtures' latest is 1, so it's shown as the newer 2.
      const res = await route.fetch();
      const body = await res.json();
      return route.fulfill({
        response: res,
        json: {
          ...body,
          latest: { ...body.latest, version: 2 },
        },
      });
    });
    const box = page.locator('[data-sharing-box]');
    await expect(box).toHaveAttribute('data-sharing-box', '1');
    await tick(page, /sharing this story on social media/);
    await page.getByRole('button', { name: 'Submit for review' }).click();
    const alert = page.getByRole('main').getByRole('alert');
    await expect(alert).toContainText(`${NO_ANSWER} Your story is saved.`);
    expect(reads).toHaveLength(1);
    expect(await shownReference(alert)).toBe(sentReference(reads[0]));
    expect(await me.stories()).toMatchObject([
      { status: 'editing', socialMediaSharingConsent: null },
    ]);
    // Submitting again sends the old version, refused again: the consent is read a second time.
    await tick(page, /sharing this story on social media/);
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(alert).toContainText(
      'Tick the box again if you agree to version 2, and submit.',
    );
    expect(reads).toHaveLength(2);
    await expect(box).toHaveAttribute('data-sharing-box', '2');
    await expect(
      box.getByText('Read the sharing consent (version 2)'),
    ).toBeVisible();
    expect(await me.stories()).toMatchObject([
      { status: 'editing', socialMediaSharingConsent: null },
    ]);
    await tick(page, /sharing this story on social media/);
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await step(page, 'Thank you for sharing your story');
    expect(await me.stories()).toMatchObject([
      { status: 'pending', socialMediaSharingConsent: { version: 2 } },
    ]);
  });

  test('a newer sharing consent that can’t be read again while the database restarts says so with the countdown and that call’s reference (REQ-ERR-024, REQ-ERR-010)', async ({
    page,
    request,
  }) => {
    await atReview(page, request, 'stale-restarting', {
      staleOnce: ['social-media-sharing-consent'],
    });
    let sent: Request | undefined;
    await page.route(sharingTexts, (route) => {
      if (sent) return route.fallback();
      sent = route.request();
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          code: 'service_restarting',
          retryAfterSeconds: 61,
        }),
      });
    });
    await tick(page, /sharing this story on social media/);
    await page.getByRole('button', { name: 'Submit for review' }).click();
    const alert = page.getByRole('main').getByRole('alert');
    await expect(alert).toContainText(
      'Our compute is currently restarting. Please try again in about 2 minutes. Your story is saved.',
    );
    expect(sent).toBeDefined();
    expect(await shownReference(alert)).toBe(sentReference(sent!));
  });

  test('signed out, the page asks people to sign in and come back', async ({
    page,
  }) => {
    await page.goto('/share');
    await expect(
      page.getByRole('link', { name: 'Sign in' }).last(),
    ).toHaveAttribute('href', '/sign-in?redirect_url=%2Fshare');
  });

  // Chromium with JavaScript turned off by Playwright still parses <noscript> as script-on,
  // so the message is checked in the page as the server sends it.
  test('without JavaScript, the page says sharing needs it', async ({
    request,
  }) => {
    const html = await (await request.get(SHARE)).text();
    expect(html).toContain('Sharing needs JavaScript');
  });

  test('the header’s Share your story leads here', async ({ page }) => {
    await page.goto(`${WEB_SIGNED_IN_URL}/get-ready`);
    await page
      .getByRole('main')
      .getByRole('link', { name: 'Share your story' })
      .click();
    await expect(page).toHaveURL(SHARE);
  });
});
