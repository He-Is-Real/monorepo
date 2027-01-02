import { randomUUID } from 'node:crypto';
import { expect, type Page, test } from './policy-watch';
import { BEHAVIOUR_DEVICES, SCREENSHOT_DEVICES } from './devices';
import {
  chooseOption,
  expectAllTargets,
  expectFocusedAndUncovered,
  expectNoHorizontalOverflow,
} from './helpers';
import { WEB_SIGNED_IN_URL } from './servers';

// /admin/ai-check: an Admin changes what the AI check is told, tries the changes on a story as a
// draft and saves them as the next version; a Moderator reads the version in use. The page fits every
// device; the behaviour runs on one phone and one desktop. The stub api-admin (stub-ai-admin.mjs)
// keeps each test's configurations apart by its session, and holds only made-up words.

/** Opens the page as `who`, a session name's start; `h1` is its title once loaded. */
async function open(page: Page, who: string, h1: string | RegExp) {
  await page.addInitScript(
    (s) => window.localStorage.setItem('e2e-session', s),
    `${who}-${randomUUID().slice(0, 8)}`,
  );
  await page.goto(`${WEB_SIGNED_IN_URL}/admin/ai-check`);
  await expect(page.getByRole('heading', { level: 1, name: h1 })).toBeVisible();
}

const LIVE = 'AI check · v2 Live';
const DRAFT = 'AI check · v3 Draft';
const prompt = (page: Page) =>
  page.getByLabel('System prompt', { exact: true });
const saveBar = (page: Page) => page.locator('[data-save-bar]');
const scores = (page: Page) => page.locator('[data-map-scores]');
const map = (page: Page) => page.getByRole('group', { name: /^Tube map:/ });
/** What storing the draft is doing. */
const draftState = (page: Page) => page.locator('[data-draft-state]');
const menuLink = (page: Page, name: string) =>
  page
    .getByRole('navigation', { name: 'Admin pages' })
    .getByRole('link', { name });
const CONFIGS = '/v1/admin/rating-configs';
/** The configurations the page sends from now on: a version's number, or "draft", and its prompt. */
function savesOf(page: Page): string[] {
  const sent: string[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'POST' || new URL(r.url()).pathname !== CONFIGS) return;
    const { version, systemPrompt } = r.postDataJSON();
    sent.push(`${version ?? 'draft'}: ${systemPrompt}`);
  });
  return sent;
}
/** Every box the browser shows from now on, by its kind; each is said yes to. */
function dialogsOf(page: Page): string[] {
  const shown: string[] = [];
  page.on('dialog', (d) => {
    shown.push(d.type());
    void d.accept();
  });
  return shown;
}
const finder = (page: Page) => page.getByLabel('Story on the map');
const results = (page: Page) => page.locator('[data-tests-results]');
const counts = (page: Page) =>
  results(page).locator('[data-tests-counts] > li');
const stories = (page: Page) => page.locator('[data-test-story]');
/** What the page asks api-admin from now on, as "POST /v1/…", without the looks at another page. */
function asksOf(page: Page): string[] {
  const asked: string[] = [];
  page.on('request', (r) => {
    const { pathname } = new URL(r.url());
    if (pathname.startsWith('/v1/') && r.method() !== 'OPTIONS')
      asked.push(`${r.method()} ${pathname}`);
  });
  return asked;
}
/** Holds every answer from `url` until the function it gives is called. */
async function hold(page: Page, url: string): Promise<() => void> {
  let release = () => undefined as void;
  const released = new Promise<void>((done) => (release = done));
  await page.route(url, async (route) => {
    await released;
    await route.continue();
  });
  return release;
}
/** Keeps the next configuration the page sends from api-admin until the function it gives is called. */
async function holdNextSave(page: Page): Promise<() => void> {
  let release = () => undefined as void;
  const released = new Promise<void>((done) => (release = done));
  let isHeld = false;
  await page.route(`**${CONFIGS}`, async (route) => {
    if (route.request().method() === 'POST' && !isHeld) {
      isHeld = true;
      await released;
    }
    // The page may have called it back meanwhile.
    await route.continue().catch(() => undefined);
  });
  return release;
}
/** The areas' titles in the page's order. */
const areas = (page: Page) =>
  page
    .locator('[data-area]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-area')));

for (const who of ['admin-ai-many', 'moderator-ai']) {
  test(`/admin/ai-check fits with 44 px targets, as ${who}`, async ({
    page,
  }, info) => {
    await open(page, who, LIVE);
    await expect(scores(page)).toContainText('These scores: version 2');
    await expect(page.locator('[data-tests-results]')).toBeVisible();
    await page.getByText('See the areas').first().click();
    await expectNoHorizontalOverflow(page);
    await expectAllTargets(page);
    if (who.startsWith('admin')) {
      await prompt(page).fill('Nine paper boats.');
      await expect(saveBar(page)).toBeVisible();
      await expectFocusedAndUncovered(prompt(page));
      await expectNoHorizontalOverflow(page);
      await expectAllTargets(page);
      await finder(page).fill('kettle');
      await expect(
        page.getByRole('option', { name: /A kettle that never was/ }).first(),
      ).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await page.keyboard.press('Escape');
      await saveBar(page).getByRole('button', { name: /^Save/ }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await expectNoHorizontalOverflow(page);
    }
    if (SCREENSHOT_DEVICES.includes(info.project.name))
      await page.screenshot({
        path: `test-output/e2e/screenshots/${info.project.name}/light-${who}.jpg`,
        fullPage: true,
        type: 'jpeg',
        scale: 'css',
        quality: 50,
      });
  });
}

test.describe('/admin/ai-check', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop',
    );
  });

  test('it opens on the story most recently checked, and every station on the map is a link (REQ-AIC-009, REQ-AIC-078)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    await expect(finder(page)).toHaveValue('A habit that became a faith');
    await expect(scores(page)).toHaveText(
      'These scores: version 2, 28 Dec 2026, 03:00.',
    );
    const story = '/moderation/mod_written';
    const rating = `${story}#ai-check-heading`;
    const stations = [
      ['Title', story],
      ['Themes', story],
      ['Body', story],
      ['Transcript', story],
      ['System prompt', '#prompt'],
      ['3 areas', '#areas'],
      ['Sharing Principles v1', '#principles'],
      ['Story', story],
      ['v2 config, Live', '#version'],
      ['AI', '#prompt'],
      ['Area one: 90', rating],
      ['Area two: 62', rating],
      ['Area three: 35', rating],
      ['Main rating: 35%, lowest stop', rating],
    ];
    // All of them, and no station that isn't a link.
    await expect(map(page).getByRole('link')).toHaveCount(stations.length);
    expect(
      await map(page).locator('circle[r="8"], circle[r="9"]').count(),
    ).toBe(await map(page).locator('a circle[r="8"], a circle[r="9"]').count());
    for (const [name, href] of stations) {
      await expect(
        map(page).getByRole('link', { name, exact: true }),
      ).toHaveAttribute('href', href);
      if (href.startsWith('#')) await expect(page.locator(href)).toHaveCount(1);
    }
    await expect(
      page
        .getByRole('navigation', { name: 'Admin pages' })
        .getByRole('link', { name: 'AI check' }),
    ).toHaveAttribute('aria-current', 'page');
  });

  for (const who of ['admin-ai-many', 'moderator-ai-many'])
    test(`the map shows the title of its story, whole, for a submitted story and a test story, as ${who} (REQ-AIC-105)`, async ({
      page,
    }) => {
      // As long as a title gets, with a word wider than a phone.
      const long = `${'Boats'.repeat(16)} ${'over a made-up pond '.repeat(6)}`;
      await page.route('**/v1/moderation/stories/mod_video', async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        await route.fulfill({
          response,
          json: { ...json, title: long.trim() },
        });
      });
      await open(page, who, LIVE);
      const shown = page.locator('[data-tube-map-title]');
      const shows = async (title: string) => {
        await expect(shown).toHaveText(title);
        await expect(map(page)).toHaveAccessibleName(
          new RegExp(`the story shown is “${title}”`),
        );
        // All of it, inside the map's box.
        expect(
          await shown.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth &&
              el.scrollHeight <= el.clientHeight,
          ),
        ).toBe(true);
        await expectNoHorizontalOverflow(page);
      };
      await shows('A habit that became a faith');
      await finder(page).fill('/moderation/mod_video');
      await shows(long.trim());
      await finder(page).fill('number 2 ');
      const option = page.getByRole('option', { name: /A kettle/ }).first();
      const title = 'A kettle that never was, the made-up number 2 with';
      await expect(option).toContainText(title);
      await option.click();
      await shows(`${title} more words than most`);
    });

  test('while no story is on the map, it shows no title (REQ-AIC-105)', async ({
    page,
  }) => {
    await open(page, 'admin-ai-fresh', LIVE);
    await expect(scores(page)).toHaveText(
      'No story has been checked yet. Find one above.',
    );
    await expect(page.locator('[data-tube-map-title]')).toHaveCount(0);
    await expect(map(page)).not.toHaveAccessibleName(/the story shown/);
  });

  for (const colorScheme of ['light', 'dark'] as const)
    test(`the map’s lines stand out from it at 3:1 or more, ${colorScheme}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await open(page, 'admin-ai', LIVE);
      await expect(map(page)).toBeVisible();
      const contrasts = await map(page).evaluate((svg) => {
        const ink = document.createElement('canvas').getContext('2d');
        if (!ink) throw new Error('no canvas');
        /** The colours painted over each other, as the screen shows them. */
        const painted = (...layers: [string, number][]) => {
          for (const [colour, alpha] of layers) {
            ink.globalAlpha = alpha;
            ink.fillStyle = colour;
            ink.fillRect(0, 0, 1, 1);
          }
          return [...ink.getImageData(0, 0, 1, 1).data.slice(0, 3)];
        };
        const light = (rgb: number[]) => {
          const [r, g, b] = rgb.map((c) => {
            const v = c / 255;
            return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const box = svg.closest('[data-slot="tube-map"]');
        if (!box) throw new Error('no box');
        const behind = getComputedStyle(box).backgroundColor;
        const back = light(painted([behind, 1]));
        return [...svg.querySelectorAll('path')].map((path) => {
          const { stroke, opacity, strokeOpacity } = getComputedStyle(path);
          const line = light(
            painted(
              [behind, 1],
              [stroke, Number(opacity) * Number(strokeOpacity)],
            ),
          );
          return (Math.max(line, back) + 0.05) / (Math.min(line, back) + 0.05);
        });
      });
      // Seven inputs, the two lines they merge into, and the output line.
      expect(contrasts).toHaveLength(10);
      expect(Math.min(...contrasts)).toBeGreaterThanOrEqual(3);
    });

  test('a link whose words are typed over before it opens changes nothing on the map (REQ-AIC-079)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    await expect(finder(page)).toHaveValue('A habit that became a faith');
    const linked = '**/v1/moderation/stories/mod_video';
    const asked = page.waitForRequest(linked);
    const release = await hold(page, linked);
    await finder(page).fill('https://example.com/moderation/mod_video');
    await asked;
    await finder(page).fill('k');
    const answered = page.waitForResponse(linked);
    release();
    await answered;
    // The later search is answered after it.
    await finder(page).fill('kettle');
    await expect(
      page.getByRole('option', { name: /A kettle that never was/ }),
    ).toBeVisible();
    await expect(page.getByText('Looking…')).toHaveCount(0);
    await expect(finder(page)).toHaveValue('kettle');
    await expect(
      map(page).getByRole('link', { name: 'Title', exact: true }),
    ).toHaveAttribute('href', '/moderation/mod_written');
  });

  test('test stories that can’t be loaded are said by the search box, and asked for again (REQ-AIC-079)', async ({
    page,
  }) => {
    const all = '**/v1/admin/rating-configs/*/test-results';
    await page.route(all, (r) => r.abort());
    await open(page, 'admin-ai', LIVE);
    const problem = page.locator('[data-finder-problem]');
    await expect(problem).toContainText(
      'The test stories can’t be searched. We couldn’t reach He Is Real',
    );
    await finder(page).fill('kettle');
    await expect(
      page.getByText('No waiting story has this title, link or id.'),
    ).toBeVisible();
    await page.unroute(all);
    await problem.getByRole('button', { name: 'Try again' }).click();
    await expect(problem).toHaveCount(0);
    await finder(page).fill('kettle');
    await expect(
      page.getByRole('option', { name: /A kettle that never was/ }),
    ).toBeVisible();
  });

  test('the search box finds waiting stories and test stories by title, and opens a link or an id at once (REQ-AIC-079)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    await expect(finder(page)).toHaveValue('A habit that became a faith');
    await finder(page).fill('ing');
    const waiting = page.getByRole('group', { name: 'Waiting for review' });
    await expect(waiting.getByRole('option').first()).toBeVisible();
    const found = page
      .getByRole('group', { name: 'Test stories' })
      .getByRole('option', { name: 'Waiting for a pretend bus' });
    await expect(found).toContainText('Expected 75 to 100');
    // By keyboard: up from the box goes to the last, the test story.
    await page.keyboard.press('ArrowUp');
    await expect(found).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(finder(page)).toHaveValue('Waiting for a pretend bus');
    await expect(page.getByRole('listbox')).toHaveCount(0);

    // A link opens as soon as it is pasted; an id with Enter.
    await finder(page).fill('https://example.com/moderation/mod_video');
    await expect(finder(page)).toHaveValue('The night I stopped running');
    await finder(page).fill('mod_written');
    await page.keyboard.press('Enter');
    await expect(finder(page)).toHaveValue('A habit that became a faith');

    await finder(page).fill('no such words');
    await expect(
      page.getByText('No waiting story or test story has this title'),
    ).toBeVisible();
    // Escape puts the shown story's title back.
    await page.keyboard.press('Escape');
    await expect(finder(page)).toHaveValue('A habit that became a faith');
  });

  test('"Check again with AI" rates the story with the version in use and draws the new scores (REQ-AIC-035)', async ({
    page,
  }) => {
    await open(page, 'moderator-ai', LIVE);
    await expect(scores(page)).toContainText('These scores');
    const asked = asksOf(page);
    await page.getByRole('button', { name: 'Check again with AI' }).click();
    await expect(
      page.getByRole('button', { name: 'Checking…' }),
    ).toBeDisabled();
    await expect(
      map(page).getByRole('link', { name: 'Main rating: 41%, lowest stop' }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Check again with AI' }),
    ).toBeEnabled();
    // One check, then looks for its rating until it is there.
    expect(asked[0]).toBe('POST /v1/moderation/stories/mod_written/ai-check');
    expect(new Set(asked.slice(1))).toEqual(
      new Set(['GET /v1/admin/ratings/rating_1']),
    );
  });

  test('an Admin tries unsaved changes on a story as a draft: the map shows its scores, the story’s page doesn’t, and the draft is back after a reload (REQ-AIC-004, REQ-AIC-080)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    await expect(scores(page)).toContainText('version 2');
    await prompt(page).fill('Nine paper boats.');
    await expect(
      page.getByRole('heading', { level: 1, name: DRAFT }),
    ).toBeVisible();
    await expect(
      map(page).getByRole('link', { name: 'v3 config, Draft' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Check with the draft' }).click();
    await expect(scores(page)).toContainText(
      'These scores: the version 3 draft',
    );
    await expect(
      map(page).getByRole('link', { name: 'Main rating: 76%, lowest stop' }),
    ).toBeVisible();

    // Other words than were checked: said, until they are the same again.
    const changed = page.locator('[data-draft-changed]');
    await expect(changed).toHaveCount(0);
    await prompt(page).fill('Ten paper boats.');
    await expect(changed).toHaveText(
      'You have changed the draft since this test.',
    );
    await prompt(page).fill('Nine paper boats.');
    await expect(changed).toHaveCount(0);

    // Changed while the draft is being checked: the scores that come are the earlier words'.
    const release = await hold(page, '**/v1/admin/ratings/*');
    await page.getByRole('button', { name: 'Check with the draft' }).click();
    await expect(page.getByRole('button', { name: 'Checking…' })).toBeVisible();
    await prompt(page).fill('Ten paper boats.');
    release();
    await expect(changed).toBeVisible();
    await expect(scores(page)).toContainText(
      'These scores: the version 3 draft',
    );

    // Undo brings the saved version's rating back with its words.
    await saveBar(page).getByRole('button', { name: 'Undo' }).click();
    await expect(scores(page)).toHaveText(
      'These scores: version 2, 28 Dec 2026, 03:00.',
    );
    await expect(
      map(page).getByRole('link', { name: 'Main rating: 35%, lowest stop' }),
    ).toBeVisible();

    // The review page of the story still has only the saved version's.
    const review = await page.context().newPage();
    await review.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_written`);
    const check = review.getByRole('region', { name: 'AI check' });
    await expect(check).toContainText('35%');
    await expect(check).not.toContainText('76');
    await expect(check).not.toContainText(/draft/i);
    await review.close();

    await prompt(page).fill('Nine paper boats.');
    await expect(draftState(page)).toHaveText('Draft saved');
    await page.reload();
    await expect(prompt(page)).toHaveValue('Nine paper boats.');
    await expect(
      page.getByRole('heading', { level: 1, name: DRAFT }),
    ).toBeVisible();
    // The story's own rating is still the saved version's.
    await expect(scores(page)).toContainText('These scores: version 2');
    await saveBar(page).getByRole('button', { name: 'Undo' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: LIVE }),
    ).toBeVisible();
    await expect(saveBar(page)).toHaveCount(0);
  });

  test('an Admin renames, moves, removes and adds areas, and saves them as the next version (REQ-AIC-001, REQ-AIC-081)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    await page.getByRole('button', { name: 'Rename Area one' }).click();
    await page.getByLabel('Rename Area one').fill('Area first');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Move Area first down' }).click();
    await page.getByRole('button', { name: 'Remove Area three' }).click();
    await page.getByRole('button', { name: 'Add an area' }).click();
    await page.getByLabel('New area’s title').fill('Area two');
    await page.keyboard.press('Enter');
    // Focus is in the new area's guidance.
    await page.keyboard.type('Green clouds.');
    expect(await areas(page)).toEqual(['Area two', 'Area first', 'Area two']);

    // A repeated title is refused on the page, at the title.
    const save = saveBar(page).getByRole('button', {
      name: 'Save as version 3…',
    });
    await save.click();
    await expect(
      page.getByText('Another area has this title. Rename one of them.'),
    ).toBeVisible();
    const repeated = page
      .getByRole('button', { name: 'Rename Area two' })
      .last();
    await expect(repeated).toBeFocused();
    await repeated.click();
    await page.getByLabel('Rename Area two').last().fill('Area four');
    await page.keyboard.press('Enter');

    await save.click();
    const confirm = page.getByRole('alertdialog', {
      name: 'Save as version 3?',
    });
    await expect(confirm.getByRole('listitem')).toHaveText([
      'Area 2 “Area first”: renamed from “Area one”',
      'Area 3 “Area four”: added',
      'Area “Area three”: removed',
      'Areas: in a new order',
    ]);
    await confirm.getByRole('button', { name: 'Yes, save' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'AI check · v3 Live' }),
    ).toBeVisible();
    const done = page.locator('[data-save-status="done"]');
    await expect(done).toBeFocused();
    await expect(done).toHaveText(
      'Saved as version 3. Every check uses it from now on.',
    );
    expect(await areas(page)).toEqual(['Area two', 'Area first', 'Area four']);
    await page.getByText('See all versions').click();
    await expect(page.locator('#version').getByRole('listitem')).toHaveText([
      /^Version 3, saved .* \(current\) · principles v1$/,
      /^Version 2, saved 28 Dec 2026, 02:00 · principles v1$/,
      /^Version 1, saved 28 Dec 2026, 01:00 · principles v1$/,
    ]);
  });

  test('a save names the version it made, when another Admin has saved one since (REQ-AIC-001)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    await prompt(page).fill('Nine paper boats.');
    // Read after the save: the next version is in use already.
    await page.route('**/v1/admin/rating-configs/current', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      return route.fulfill({
        response,
        json: { ...body, version: body.version + 1 },
      });
    });
    await saveBar(page).getByRole('button', { name: /^Save/ }).click();
    await page.getByRole('button', { name: 'Yes, save' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'AI check · v4 Live' }),
    ).toBeVisible();
    await expect(page.locator('[data-save-status="done"]')).toHaveText(
      'Saved as version 3.',
    );
  });

  test('once a version is saved nothing counts as unsaved, while the page still reads it (REQ-AIC-001, REQ-AIC-081)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    const asked: string[] = [];
    page.on('dialog', (d) => {
      asked.push(d.type());
      return d.dismiss();
    });
    await prompt(page).fill('Nine paper boats.');
    const release = await hold(page, '**/v1/admin/rating-configs/current');
    const reading = page.waitForRequest('**/v1/admin/rating-configs/current');
    await saveBar(page).getByRole('button', { name: /^Save/ }).click();
    await page.getByRole('button', { name: 'Yes, save' }).click();
    await reading;
    await expect(saveBar(page)).toHaveCount(0);
    await expect(prompt(page)).toHaveValue('Nine paper boats.');
    await expect(prompt(page)).toBeDisabled();
    // Nor does leaving ask.
    await page
      .getByRole('navigation', { name: 'Admin pages' })
      .getByRole('link', { name: 'Themes' })
      .click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Themes' }),
    ).toBeVisible();
    expect(asked).toEqual([]);
    release();
  });

  test('the page stores a draft once typing stops, one save at a time, and a reload brings it back (REQ-AIC-077, REQ-AIC-004)', async ({
    page,
  }) => {
    await page.clock.install();
    await open(page, 'admin-ai', LIVE);
    const sent = savesOf(page);
    const dialogs = dialogsOf(page);
    const release = await holdNextSave(page);
    await prompt(page).fill('');
    await prompt(page).pressSequentially('Nine boats');
    await page.clock.fastForward(10_000);
    await expect(draftState(page)).toHaveText('Saving…');
    await expect(draftState(page)).toHaveAttribute('role', 'status');
    expect(sent).toEqual(['draft: Nine boats']);
    // Changed meanwhile: sent once the first is answered, not beside it.
    await prompt(page).fill('Ten boats');
    await page.clock.fastForward(10_000);
    expect(sent).toHaveLength(1);
    release();
    await expect
      .poll(() => sent)
      .toEqual(['draft: Nine boats', 'draft: Ten boats']);
    await expect(draftState(page)).toHaveText('Draft saved');
    // The save bar is about a version: it still counts the change.
    await expect(saveBar(page)).toContainText('1 change not saved yet');

    await page.reload();
    await expect(
      page.getByRole('heading', { level: 1, name: DRAFT }),
    ).toBeVisible();
    await expect(prompt(page)).toHaveValue('Ten boats');
    // All of it was stored, so the browser had nothing to ask.
    expect(dialogs).toEqual([]);
  });

  test('a page hidden during a save sends the newest words at once, and the older ones arriving after them don’t come back (REQ-AIC-077)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    const sent = savesOf(page);
    const release = await holdNextSave(page);
    await prompt(page).fill('Nine boats');
    await expect(draftState(page)).toHaveText('Saving…');
    await prompt(page).fill('Ten boats');
    const answered = page.waitForResponse(`**${CONFIGS}`);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => true,
      });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await answered;
    expect(sent).toEqual(['draft: Nine boats', 'draft: Ten boats']);
    await expect(draftState(page)).toHaveText('Saving…');
    release();
    await expect(draftState(page)).toHaveText('Draft saved');
    await page.reload();
    await expect(prompt(page)).toHaveValue('Ten boats');
  });

  test('a page reloaded during a save stores the newest words, and the older ones don’t come back (REQ-AIC-077)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    const dialogs = dialogsOf(page);
    const release = await holdNextSave(page);
    await prompt(page).fill('Nine paper boats.');
    await expect(draftState(page)).toHaveText('Saving…');
    await prompt(page).fill('Ten paper boats.');
    await page.reload();
    expect(dialogs).toEqual(['beforeunload']);
    release();
    // The page may have been read again before the draft arrived.
    await expect(async () => {
      await page.reload();
      await expect(prompt(page)).toHaveValue('Ten paper boats.', {
        timeout: 3_000,
      });
    }).toPass();
  });

  test('a link of the Admin menu stores the draft at once and asks nothing, and the page shows it again (REQ-AIC-077)', async ({
    page,
  }) => {
    await page.clock.install();
    await open(page, 'admin-ai', LIVE);
    const sent = savesOf(page);
    const dialogs = dialogsOf(page);
    // Time stands still: only leaving can store it.
    await page.clock.pauseAt(Date.now() + 60_000);
    await prompt(page).fill('Nine paper boats.');
    await menuLink(page, 'Themes').click();
    expect(dialogs).toEqual([]);
    await expect.poll(() => sent).toEqual(['draft: Nine paper boats.']);
    await page.clock.resume();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Themes' }),
    ).toBeVisible();
    await menuLink(page, 'AI check').click();
    await expect(
      page.getByRole('heading', { level: 1, name: DRAFT }),
    ).toBeVisible();
    await expect(prompt(page)).toHaveValue('Nine paper boats.');
    expect(dialogs).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  test('a page reloaded before its changes are stored asks, and stores them as it goes (REQ-AIC-077)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    const dialogs = dialogsOf(page);
    await prompt(page).fill('Nine paper boats.');
    await page.reload();
    expect(dialogs).toEqual(['beforeunload']);
    // The page may have been read again before the draft arrived.
    await expect(async () => {
      await page.reload();
      await expect(
        page.getByRole('heading', { level: 1, name: DRAFT }),
      ).toBeVisible({ timeout: 3_000 });
    }).toPass();
    await expect(prompt(page)).toHaveValue('Nine paper boats.');
  });

  test('changes that can’t be saved yet aren’t stored, and no error is added; they are once put right (REQ-AIC-077)', async ({
    page,
  }) => {
    await page.clock.install();
    await open(page, 'admin-ai', LIVE);
    const sent = savesOf(page);
    await page.getByRole('button', { name: 'Add an area' }).click();
    await page.getByLabel('New area’s title').fill('Area one');
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-area="Area one"]')).toHaveCount(2);
    await page.clock.fastForward(10_000);
    await expect(draftState(page)).toHaveText('');
    await expect(page.locator('main').getByRole('alert')).toHaveCount(0);
    expect(sent).toEqual([]);
    await page.getByRole('button', { name: 'Rename Area one' }).last().click();
    await page.getByLabel('Rename Area one').last().fill('Area four');
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-area="Area four"]')).toHaveCount(1);
    await page.clock.fastForward(10_000);
    await expect(draftState(page)).toHaveText('Draft saved');
    expect(sent).toHaveLength(1);

    // Nor does an API that refuses the words as not valid add one.
    await page.route(`**${CONFIGS}`, (route) =>
      route.fulfill({
        status: 400,
        contentType: 'application/problem+json',
        headers: { 'access-control-allow-origin': '*' },
        json: {
          type: 'about:blank',
          title: 'Validation failed',
          status: 400,
          code: 'validation_failed',
          errors: [{ pointer: '/areas', message: 'Made-up refusal.' }],
        },
      }),
    );
    const refused = page.waitForResponse(`**${CONFIGS}`);
    await prompt(page).fill('Nine paper boats.');
    await page.clock.fastForward(10_000);
    await refused;
    await expect(draftState(page)).toHaveText('');
    await expect(page.getByText('Made-up refusal.')).toHaveCount(0);
  });

  test('a draft that couldn’t be stored is said, and "Try again" stores it (REQ-AIC-077)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    await page.route(`**${CONFIGS}`, (r) => r.abort());
    await prompt(page).fill('Nine paper boats.');
    await expect(draftState(page)).toContainText(
      'We couldn’t reach He Is Real',
    );
    await expect(prompt(page)).toHaveValue('Nine paper boats.');
    await page.unroute(`**${CONFIGS}`);
    await saveBar(page).getByRole('button', { name: 'Try again' }).click();
    await expect(draftState(page)).toHaveText('Draft saved');
  });

  test('a discarded draft doesn’t come back, and the next change starts from the version in use (REQ-AIC-004, REQ-AIC-091)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    const live = await prompt(page).inputValue();
    const sent = savesOf(page);
    await page.getByRole('button', { name: 'Remove Area three' }).click();
    await prompt(page).fill('Nine paper boats.');
    await expect(draftState(page)).toHaveText('Draft saved');
    const cleared = page.waitForResponse(`**${CONFIGS}`);
    await saveBar(page).getByRole('button', { name: 'Undo' }).click();
    await expect(saveBar(page)).toHaveCount(0);
    await cleared;
    expect(sent).toEqual(['draft: Nine paper boats.', `draft: ${live}`]);

    await page.reload();
    await expect(
      page.getByRole('heading', { level: 1, name: LIVE }),
    ).toBeVisible();
    await expect(prompt(page)).toHaveValue(live);
    await expect(saveBar(page)).toHaveCount(0);
    await prompt(page).fill('Ten paper boats.');
    await expect(draftState(page)).toHaveText('Draft saved');
    await page.reload();
    await expect(prompt(page)).toHaveValue('Ten paper boats.');
    expect(await areas(page)).toEqual(['Area one', 'Area two', 'Area three']);
  });

  test('a discarded draft that couldn’t be cleared is said and the browser warns, until "Try again" clears it (REQ-AIC-091)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    const live = await prompt(page).inputValue();
    await prompt(page).fill('Nine paper boats.');
    await expect(draftState(page)).toHaveText('Draft saved');
    await page.route(`**${CONFIGS}`, (r) =>
      r.request().method() === 'POST' ? r.abort() : r.continue(),
    );
    await saveBar(page).getByRole('button', { name: 'Undo' }).click();
    await expect(saveBar(page)).toHaveCount(0);
    await expect(draftState(page)).toContainText(
      'We couldn’t reach He Is Real',
    );
    // Closing asks; the Admin stays.
    const warned = page.waitForEvent('dialog');
    await page.close({ runBeforeUnload: true });
    const warning = await warned;
    expect(warning.type()).toBe('beforeunload');
    await warning.dismiss();
    await expect(draftState(page)).toContainText(
      'We couldn’t reach He Is Real',
    );

    await page.unroute(`**${CONFIGS}`);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(
      0,
    );
    await expect(draftState(page)).toHaveText('');
    const dialogs = dialogsOf(page);
    await page.reload();
    await expect(
      page.getByRole('heading', { level: 1, name: LIVE }),
    ).toBeVisible();
    await expect(prompt(page)).toHaveValue(live);
    expect(dialogs).toEqual([]);
  });

  test('Undo on a page whose version is no longer in use shows the one that is, with no draft (REQ-AIC-091)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    await prompt(page).fill('Nine paper boats.');
    await expect(draftState(page)).toHaveText('Draft saved');
    const other = await page.context().newPage();
    await other.goto(`${WEB_SIGNED_IN_URL}/admin/ai-check`);
    await expect(prompt(other)).toHaveValue('Nine paper boats.');
    await prompt(other).fill('Eleven paper boats.');
    await saveBar(other).getByRole('button', { name: /^Save/ }).click();
    await other.getByRole('button', { name: 'Yes, save' }).click();
    const newer = { level: 1, name: 'AI check · v3 Live' } as const;
    await expect(other.getByRole('heading', newer)).toBeVisible();
    await other.close();

    const sent = savesOf(page);
    // A draft stored after that version would come back on top of it.
    await prompt(page).fill('Ten paper boats.');
    await expect(draftState(page)).toHaveText('Draft saved');
    // Words typed while Undo finds out are kept: the page asks to reload.
    const release = await hold(page, `**${CONFIGS}/current`);
    const undo = saveBar(page).getByRole('button', { name: 'Undo' });
    await undo.click();
    await prompt(page).fill('Twelve paper boats.');
    release();
    await expect(page.locator('[data-save-status="stale"]')).toBeVisible();
    await expect(prompt(page)).toHaveValue('Twelve paper boats.');
    await expect(draftState(page)).toHaveText('Draft saved');

    await undo.click();
    await expect(page.getByRole('heading', newer)).toBeVisible();
    await expect(prompt(page)).toHaveValue('Eleven paper boats.');
    await expect(saveBar(page)).toHaveCount(0);
    expect(sent).toEqual([
      'draft: Ten paper boats.',
      'draft: Eleven paper boats.',
      'draft: Twelve paper boats.',
      'draft: Eleven paper boats.',
    ]);
    await page.reload();
    await expect(page.getByRole('heading', newer)).toBeVisible();
    await expect(prompt(page)).toHaveValue('Eleven paper boats.');
  });

  test('"Check with the draft" and the page’s own save store the same words once (REQ-AIC-077, REQ-AIC-080)', async ({
    page,
  }) => {
    await page.clock.install();
    await open(page, 'admin-ai', LIVE);
    const sent = savesOf(page);
    const check = page.getByRole('button', { name: 'Check with the draft' });
    await prompt(page).fill('Nine paper boats.');
    await check.click();
    await page.clock.fastForward(10_000);
    await expect(scores(page)).toContainText('the version 3 draft');
    await expect(draftState(page)).toHaveText('Draft saved');
    await prompt(page).fill('Ten paper boats.');
    await page.clock.fastForward(10_000);
    await expect(draftState(page)).toHaveText('Draft saved');
    await check.click();
    await page.clock.fastForward(10_000);
    await expect(page.locator('[data-draft-changed]')).toHaveCount(0);
    expect(sent).toEqual([
      'draft: Nine paper boats.',
      'draft: Ten paper boats.',
    ]);
  });

  test('a version is saved after the draft on its way, so that draft doesn’t come back (REQ-AIC-004, REQ-AIC-077)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    const sent = savesOf(page);
    const release = await hold(page, `**${CONFIGS}`);
    await prompt(page).fill('Nine paper boats.');
    await expect(draftState(page)).toHaveText('Saving…');
    await prompt(page).fill('Ten paper boats.');
    await saveBar(page).getByRole('button', { name: /^Save/ }).click();
    await page.getByRole('button', { name: 'Yes, save' }).click();
    await expect(prompt(page)).toBeDisabled();
    expect(sent).toEqual(['draft: Nine paper boats.']);
    release();
    await expect(
      page.getByRole('heading', { level: 1, name: 'AI check · v3 Live' }),
    ).toBeVisible();
    expect(sent).toEqual(['draft: Nine paper boats.', '3: Ten paper boats.']);
    await page.reload();
    await expect(
      page.getByRole('heading', { level: 1, name: 'AI check · v3 Live' }),
    ).toBeVisible();
    await expect(prompt(page)).toHaveValue('Ten paper boats.');
  });

  test('a new area is never mistaken for a saved one (REQ-AIC-003, REQ-AIC-081)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    const add = async (title: string) => {
      await page.getByRole('button', { name: 'Add an area' }).click();
      await page.getByLabel('New area’s title').fill(title);
      await page.keyboard.press('Enter');
    };
    // Every key a title can give: the page's own id for a new area is none of them.
    await add('New 1');
    await saveBar(page).getByRole('button', { name: /^Save/ }).click();
    await page.getByRole('button', { name: 'Yes, save' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'AI check · v3 Live' }),
    ).toBeVisible();
    await page.reload();
    await expect(page.locator('[data-area="New 1"]')).toBeVisible();
    await add('Area five');
    const guidance = page
      .locator('[data-area="Area five"]')
      .getByLabel('Guidance');
    // The focus goes there once the card is drawn: what is typed sooner is lost.
    await expect(guidance).toBeFocused();
    await page.keyboard.type('Green clouds.');
    await expect(guidance).toHaveValue('Green clouds.');
    await expect(
      page.locator('[data-area="New 1"]').getByLabel('Guidance'),
    ).toHaveValue('');
  });

  test('a mouse drags an area card to a new place (REQ-AIC-081)', async ({
    page,
  }, info) => {
    test.skip(info.project.name !== 'desktop-1280', 'a mouse');
    await open(page, 'admin-ai', LIVE);
    const card = page.locator('[data-area="Area one"]');
    const target = page.locator('[data-area="Area two"]');
    // Both cards on the screen: the mouse can't reach one that isn't.
    await page.locator('#areas').evaluate((el) => {
      el.scrollIntoView({ block: 'start', behavior: 'instant' });
    });
    const from = await card
      .getByRole('button', { name: /^Rename/ })
      .boundingBox();
    const to = await target.boundingBox();
    if (!from || !to) throw new Error('no cards');
    await page.mouse.move(from.x + 10, from.y + 10);
    await page.mouse.down();
    await page.mouse.move(from.x + 10, from.y + 40, { steps: 4 });
    await page.mouse.move(from.x + 10, to.y + 20, { steps: 8 });
    await expect(page.getByText('Area one lands here')).toBeVisible();
    await page.mouse.up();
    await expect
      .poll(() => areas(page))
      .toEqual(['Area two', 'Area one', 'Area three']);
    // The drop is not a press on the title.
    await expect(page.getByLabel('Rename Area one')).toHaveRole('button');
  });

  test('when another Admin saved first, nothing typed is lost (REQ-AIC-002, REQ-AIC-082)', async ({
    page,
  }) => {
    await open(page, 'admin-ai-raced', LIVE);
    await prompt(page).fill('Ten paper boats.');
    await saveBar(page).getByRole('button', { name: /^Save/ }).click();
    await page.getByRole('button', { name: 'Yes, save' }).click();
    const stale = page.locator('[data-save-status="stale"]');
    await expect(stale).toBeFocused();
    await expect(prompt(page)).toHaveValue('Ten paper boats.');

    // Reloading without a connection loses nothing either.
    await page.route('**/v1/admin/rating-configs/current', (r) => r.abort());
    await stale.getByRole('button', { name: 'Reload' }).click();
    await expect(stale).toContainText('We couldn’t reach He Is Real');
    await expect(prompt(page)).toHaveValue('Ten paper boats.');
    await page.unroute('**/v1/admin/rating-configs/current');

    // While a slow reload is on its way, the keys do nothing: nothing can be typed and then lost.
    const release = await hold(page, '**/v1/admin/rating-configs/current');
    await prompt(page).fill('Ten paper boats and a raft.');
    await stale.getByRole('button', { name: 'Reload' }).click();
    await expect(stale.getByRole('button', { name: 'Reload' })).toBeDisabled();
    await expect(
      saveBar(page).getByRole('button', { name: 'Undo' }),
    ).toBeDisabled();
    await prompt(page).click({ force: true });
    await page.keyboard.type(' More.');
    const shown = await prompt(page).inputValue();
    release();
    await expect(
      page.getByRole('heading', { level: 1, name: 'AI check · v4 Draft' }),
    ).toBeVisible();
    await expect(prompt(page)).toHaveValue(shown);
    expect(shown).toBe('Ten paper boats and a raft.');
    await expect(page.locator('[data-save-status="reloaded"]')).toBeFocused();
    // What the other Admin added is listed, as it would go.
    await expect(saveBar(page)).toContainText(
      'Area “Area of another Admin”: removed',
    );
    await expect(
      saveBar(page).getByRole('button', { name: 'Save as version 4…' }),
    ).toBeEnabled();
  });

  test('a Moderator reads the version in use as text and can change nothing (REQ-AIC-083)', async ({
    page,
  }) => {
    const asked = asksOf(page);
    await open(page, 'moderator-ai', LIVE);
    await expect(
      page.getByText('Only an Admin can change this configuration.'),
    ).toBeVisible();
    await expect(page.locator('#prompt')).toContainText('Seven paper boats');
    await expect(
      page.locator('#areas').getByRole('heading', { level: 3 }),
    ).toHaveText(['Area one', 'Area two', 'Area three']);
    // The one box on the page is the search.
    await expect(page.locator('main').getByRole('textbox')).toHaveCount(0);
    await expect(
      page.locator('#areas, #prompt, #principles').getByRole('button'),
    ).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(/draft/i);
    await page.getByText('Read Sharing Principles version 1').click();
    await expect(
      page.locator('[data-legal-document="sharing-principles"]'),
    ).toBeVisible();

    // A test story can be seen on the map, not checked.
    await finder(page).fill('kettle');
    await page.getByRole('option', { name: /A kettle/ }).click();
    await expect(page.locator('[data-check-why]')).toHaveText(
      'Only an Admin can check a test story.',
    );
    await expect(
      page.getByRole('button', { name: 'Check again with AI' }),
    ).toBeDisabled();
    // Nothing was sent, and of the configurations only the saved ones were asked for.
    expect(asked.filter((a) => !a.startsWith('GET '))).toEqual([]);
    expect(new Set(asked.filter((a) => a.includes('/v1/admin/')))).toEqual(
      new Set([
        'GET /v1/admin/ai-check',
        'GET /v1/admin/rating-configs/current',
        'GET /v1/admin/rating-configs',
        'GET /v1/admin/rating-configs/config_2/test-results',
        // The version its results are compared with.
        'GET /v1/admin/rating-configs/config_1/test-results',
      ]),
    );
  });

  const check = (page: Page) =>
    page.getByRole('button', { name: /^(Check again with AI|Check with)/ });
  const why = (page: Page) => page.locator('[data-check-why]');

  test('while the AI check is off, no story can be checked and the page says so (REQ-AIC-033, REQ-AIC-076)', async ({
    page,
  }) => {
    await open(page, 'admin-ai-off', LIVE);
    // A rated story keeps its scores.
    await expect(scores(page)).toContainText('These scores');
    await expect(why(page)).toHaveText('The AI check is off.');
    await expect(check(page)).toBeDisabled();
    // Nor with a draft.
    await prompt(page).fill('Nine paper boats.');
    await expect(check(page)).toHaveText('Check with the draft');
    await expect(check(page)).toBeDisabled();
    // A waiting story that was never rated says it where its scores would be.
    await finder(page).fill('/moderation/mod_video');
    await expect(scores(page)).toHaveText('AI check is off.');
    await expect(check(page)).toBeDisabled();
    await finder(page).fill('kettle');
    await page.getByRole('option', { name: /A kettle/ }).click();
    await expect(finder(page)).toHaveValue('A kettle that never was');
    await expect(why(page)).toHaveText('The AI check is off.');
    await expect(check(page)).toBeDisabled();
  });

  test('while only test stories are sent to the AI, an Admin can check those and no submitted story (REQ-AIC-076)', async ({
    page,
  }) => {
    await open(page, 'admin-ai-tests-only', LIVE);
    await expect(scores(page)).toContainText('These scores');
    await expect(why(page)).toHaveText('The AI check is off.');
    await expect(check(page)).toBeDisabled();
    await finder(page).fill('kettle');
    await page.getByRole('option', { name: /A kettle/ }).click();
    await expect(why(page)).toHaveCount(0);
    await check(page).click();
    await expect(
      map(page).getByRole('link', { name: 'Main rating: 41%, lowest stop' }),
    ).toBeVisible();
  });

  test('when the page can’t read whether the AI check is on, a press is refused and the page says why (REQ-AIC-076)', async ({
    page,
  }) => {
    await page.route('**/v1/admin/ai-check', (r) => r.abort());
    await open(page, 'admin-ai-off', LIVE);
    await check(page).click();
    const problem = page.locator('[data-map-problem]');
    await expect(problem).toHaveText('The AI check is off.');
    // Nor does a story that was never rated, whose own state says it is off, hold the press back.
    await finder(page).fill('/moderation/mod_video');
    await expect(scores(page)).toHaveText('AI check is off.');
    await expect(problem).toHaveCount(0);
    await check(page).click();
    await expect(problem).toHaveText('The AI check is off.');
  });

  test('before the first version, an Admin writes it and a Moderator reads that there is none (REQ-AIC-084)', async ({
    page,
    browser,
  }) => {
    await open(page, 'admin-ai-none', 'AI check · v1 Draft');
    await expect(
      page.getByText('Nothing has been saved yet, so the AI check has nothing'),
    ).toBeVisible();
    await prompt(page).fill('Eleven paper boats.');
    await saveBar(page).getByRole('button', { name: /^Save/ }).click();
    await expect(page.getByText('Add at least one area.')).toBeVisible();
    await page.getByRole('button', { name: 'Add an area' }).click();
    await page.getByLabel('New area’s title').fill('Area one');
    await page.keyboard.press('Enter');
    await saveBar(page)
      .getByRole('button', { name: 'Save as version 1…' })
      .click();
    await page.getByRole('button', { name: 'Yes, save' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'AI check · v1 Live' }),
    ).toBeVisible();

    const other = await browser.newPage();
    await open(other, 'moderator-ai-none', 'AI check');
    await expect(
      other.getByText('No AI check configuration has been saved yet.'),
    ).toBeVisible();
    await other.close();
  });

  test('with no connection the page says so and tries again when asked', async ({
    page,
  }) => {
    const all = '**/v1/admin/rating-configs/current';
    await page.route(all, (r) => r.abort());
    await open(page, 'admin-ai', 'AI check');
    await expect(page.getByText('We couldn’t reach He Is Real')).toBeVisible();
    await page.unroute(all);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: LIVE }),
    ).toBeVisible();
  });

  test('an Admin tests the draft: the page shows how far it is, then the counts, the lists and how it compares (REQ-AIC-005, REQ-AIC-092, REQ-AIC-093)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    // The version in use has a test already, beside the one before it.
    await expect(results(page)).toContainText('Test of version 2');
    await expect(counts(page)).toHaveText([
      '1 of 4as expected1 more than version 1',
      // The two below, and a good story given more than we expect.
      '3 of 4not as expected',
      '1 of 2good stories marked down',
      '1 of 2bad stories passed',
      '0 of 2bad stories out of expected range',
    ]);
    await page
      .getByRole('tab', { name: 'Changed since version 1 (2)' })
      .click();
    await expect(stories(page)).toHaveCount(2);

    await prompt(page).fill('Nine paper boats.');
    await expect(saveBar(page)).toContainText(
      'This draft has not been tested.',
    );
    const go = page.getByRole('button', {
      name: 'Test the draft on 4 test stories',
    });
    await go.click();
    await expect(go).toBeDisabled();
    await expect(
      page.getByRole('button', { name: 'Final check on 30' }),
    ).toBeDisabled();
    await expect(page.locator('[data-tests-progress]')).toContainText(
      'The test is running: 2 of 4 stories checked, 1 couldn’t be made',
    );
    await expect(results(page)).toContainText('Test of the version 3 draft');
    await expect(go).toBeEnabled();
    await expect(saveBar(page)).toContainText(
      'Last test of this draft: 2 of 4 as expected',
    );
    const ofDraft = [
      '2 of 4as expected1 more than version 2',
      '2 of 4not as expected',
      '0 of 2good stories marked down',
      '0 of 2bad stories passed',
      '0 of 2bad stories out of expected range',
      '1 of 4couldn’t be made',
    ];
    await expect(counts(page)).toHaveText(ofDraft);
    await expect(
      page.getByRole('tab', { name: 'Changed since version 2 (2)' }),
    ).toBeVisible();

    // The one not made is in the list of those not as expected, with why.
    await expect(stories(page)).toHaveCount(2);
    await expect(stories(page).last()).toContainText(
      'The rating couldn’t be made.',
    );
    await page.getByRole('tab', { name: 'All (4)' }).click();
    const first = stories(page).first();
    await expect(first).toContainText('Out of expected range');
    await expect(first).toContainText('Expected 75 to 90 · AI gave 100');
    await expect(first).toContainText(
      'A made-up note about the lantern in the made-up hall.',
    );
    await first.getByText('See the areas').click();
    await expect(
      first.getByRole('list', { name: 'Rating per area' }),
    ).toBeVisible();
    await chooseOption(page.getByLabel('Compare with'), 'Nothing');
    await expect(page.getByRole('tab')).toHaveText([
      'Not as expected (2)',
      'All (4)',
    ]);

    // Other words than were tested: said, until they are tested too.
    await prompt(page).fill('Ten paper boats.');
    await expect(results(page).locator('[data-draft-changed]')).toBeVisible();
    await expect(saveBar(page)).toContainText(
      'This draft has not been tested.',
    );

    // Saved with the words that were tested, the version keeps the results.
    await prompt(page).fill('Nine paper boats.');
    await saveBar(page).getByRole('button', { name: /^Save/ }).click();
    await page.getByRole('button', { name: 'Yes, save' }).click();
    await expect(results(page)).toContainText('Test of version 3');
    await expect(counts(page)).toHaveText(ofDraft);
  });

  test('a test still running is never shown as a result, nor compared with (REQ-AIC-093, REQ-AIC-094)', async ({
    page,
  }) => {
    // Version 2's test and final check are half done, for as long as this page looks.
    const going = { startedAt: '2026-12-28T04:00:00.000Z', finished: false };
    let of = 'config_2';
    await page.route(
      '**/v1/admin/rating-configs/*/test-results',
      async (route) => {
        const res = await route.fetch();
        const body = await res.json();
        if (!route.request().url().endsWith(`/${of}/test-results`))
          return route.fulfill({ response: res });
        return route.fulfill({
          response: res,
          json: {
            ...body,
            run: { ...going, total: 4, rated: 2, failed: 0 },
            finalCheck: {
              run: { ...going, total: 30, rated: 12, failed: 0 },
              summary: { ...body.summary, total: 30 },
            },
          },
        });
      },
    );
    await open(page, 'admin-ai', LIVE);
    await expect(page.locator('[data-tests-progress]')).toContainText(
      'The test is running: 2 of 4',
    );
    await expect(page.locator('[data-tests-unfinished]')).toHaveText(
      'The final check has not finished yet.',
    );
    await expect(page.locator('[data-tests-counts]')).toHaveCount(0);

    // Version 1's is the one half done: version 2's results show, beside nothing.
    of = 'config_1';
    await page.reload();
    await expect(results(page)).toContainText(
      'The test of version 1 has not finished yet.',
    );
    await expect(counts(page).first()).toHaveText('1 of 4as expected');
    await expect(page.getByRole('tab')).toHaveText([
      'Not as expected (3)',
      'All (4)',
    ]);
  });

  test('a test is announced as it starts and ends, not at every step between (REQ-AIC-092)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    await expect(results(page)).toBeVisible();
    // Everything a live region of the section says, as it changes.
    await page.locator('#test-stories').evaluate((section) => {
      const said: string[] = [];
      Object.assign(window, { said });
      new MutationObserver(() => {
        const words = [...section.querySelectorAll('[role="status"]')]
          .map((el) => el.textContent ?? '')
          .join('');
        if (words && words !== said.at(-1)) said.push(words);
      }).observe(section, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    });
    const release = await hold(page, '**/test-run');
    await page.getByRole('button', { name: /^Test version 2/ }).click();
    const bar = page.getByRole('progressbar', { name: 'Stories checked' });
    await expect(bar).toBeVisible();
    // How many there are isn't known yet, so neither is how far it is.
    await expect(bar).not.toHaveAttribute('aria-valuenow');
    release();
    await expect(bar).toHaveAttribute('aria-valuenow', '2');
    await expect(bar).toHaveAttribute('aria-valuemax', '4');
    await expect(results(page)).toBeVisible();
    expect(await page.evaluate(() => Reflect.get(window, 'said'))).toEqual([
      'The test is running.',
      'The test has finished.',
    ]);
  });

  test('leaving the page while a test is being started asks for no results afterwards (REQ-AIC-092)', async ({
    page,
  }) => {
    await page.clock.install();
    await open(page, 'admin-ai', LIVE);
    await expect(results(page)).toBeVisible();
    const release = await hold(page, '**/test-run');
    const sent = page.waitForRequest('**/test-run');
    await page.getByRole('button', { name: /^Test version 2/ }).click();
    await sent;
    await page
      .getByRole('navigation', { name: 'Admin pages' })
      .getByRole('link', { name: 'Themes' })
      .click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Themes' }),
    ).toBeVisible();
    const asked = asksOf(page);
    const started = page.waitForResponse('**/test-run');
    release();
    await (await started).finished();
    // Each step is longer than the page waits before it looks; the answer is dealt with by the first's end.
    for (let i = 0; i < 5; i++) await page.clock.runFor(4_000);
    expect(asked.filter((a) => a.endsWith('/test-results'))).toEqual([]);
  });

  test('the final check gives counts alone, and a reload finds a test still running (REQ-AIC-008, REQ-AIC-092, REQ-AIC-094)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    await expect(results(page)).toBeVisible();
    await expect(scores(page)).toContainText('These scores');
    const asked = asksOf(page);
    const sent = page.waitForRequest('**/test-run');
    await page.getByRole('button', { name: 'Final check on 30' }).click();
    expect((await sent).postDataJSON()).toEqual({ set: 'heldBack' });
    await expect(
      page.locator('[data-tests-progress="heldBack"]'),
    ).toBeVisible();
    await expect(page.locator('[data-tests-progress]')).toContainText(
      '15 of 30 stories checked',
    );
    const card = page.locator('[data-final-check]');
    await expect(card).toContainText('Final check of version 2');
    await expect(card.getByRole('listitem').first()).toHaveText(
      '25 of 30as expected',
    );
    await expect(card).toContainText('Only the counts are shown.');
    await expect(card.getByRole('listitem')).toHaveCount(5);
    // One press, then looks at the counts: no story or rating of its own is asked for.
    expect(asked[0]).toBe('POST /v1/admin/rating-configs/config_2/test-run');
    expect(new Set(asked.slice(1))).toEqual(
      new Set(['GET /v1/admin/rating-configs/config_2/test-results']),
    );

    const looked = page.waitForResponse((r) =>
      r.url().endsWith('/config_2/test-results'),
    );
    await page
      .getByRole('button', { name: 'Test version 2 on 4 test stories' })
      .click();
    await looked;
    await page.reload();
    await expect(page.locator('[data-tests-progress]')).toContainText(
      'The test is running: 2 of 4',
    );
    await expect(results(page)).toBeVisible();
    await expect(page.locator('[data-tests-progress]')).toHaveCount(0);
  });

  test('a changed draft is said beside its final check and a test story’s scores on the map too (REQ-AIC-080, REQ-AIC-097)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    await finder(page).fill('bridge');
    await page.getByRole('option', { name: /Bridge of nonsense/ }).click();
    await prompt(page).fill('Nine paper boats.');
    await page.getByRole('button', { name: 'Final check on 30' }).click();
    const card = page.locator('[data-final-check]');
    await expect(card).toContainText('Final check of the version 3 draft');
    await page.getByRole('button', { name: /^Test the draft/ }).click();
    await expect(results(page)).toContainText('Test of the version 3 draft');
    await expect(scores(page)).toContainText(
      'These scores: the version 3 draft',
    );
    const changed = page.locator('[data-draft-changed]');
    await expect(changed).toHaveCount(0);

    await prompt(page).fill('Ten paper boats.');
    // On the map, the test and the final check.
    await expect(changed).toHaveCount(3);
    await expect(card).toContainText(
      'You have changed the draft since this test.',
    );
    await prompt(page).fill('Nine paper boats.');
    await expect(changed).toHaveCount(0);
  });

  test('while a test story is checked again with a changed draft, the map still says its scores are of the earlier one (REQ-AIC-080)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    await finder(page).fill('bridge');
    await page.getByRole('option', { name: /Bridge of nonsense/ }).click();
    await prompt(page).fill('Nine paper boats.');
    const check = page.getByRole('button', { name: 'Check with the draft' });
    await check.click();
    const main = map(page).getByRole('link', {
      name: 'Main rating: 76%, lowest stop',
    });
    await expect(main).toBeVisible();

    await prompt(page).fill('Ten paper boats.');
    const release = await hold(page, '**/v1/admin/ratings/*');
    await check.click();
    await expect(page.getByRole('button', { name: 'Checking…' })).toBeVisible();
    await expect(main).toBeVisible();
    const changed = page.locator('[data-draft-changed]');
    await expect(changed).toHaveText(
      'You have changed the draft since this test.',
    );
    release();
    // The new scores are of the words on the page.
    await expect(check).toBeVisible();
    await expect(changed).toHaveCount(0);
  });

  test('a draft’s results stay, said to be of an earlier draft, once the page stores the changed one; the next test is of that one (REQ-AIC-077, REQ-AIC-097)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    const sent = savesOf(page);
    const asked = asksOf(page);
    /** Stores `words` as a draft: the id api-admin gives it. */
    const draftWith = async (words: string): Promise<string> => {
      const stored = page.waitForResponse(
        (r) => r.request().method() === 'POST' && r.url().endsWith(CONFIGS),
      );
      await prompt(page).fill(words);
      const { id } = await (await stored).json();
      await expect(draftState(page)).toHaveText('Draft saved');
      return id;
    };
    const testDraft = page.getByRole('button', { name: /^Test the draft/ });
    const changed = results(page).locator('[data-draft-changed]');
    /** Tests the draft to its end: the test is started on `id`, and every look at a draft is at it. */
    const testOf = async (id: string) => {
      asked.length = 0;
      await testDraft.click();
      await expect(page.locator('[data-tests-progress]')).toBeVisible();
      await expect(testDraft).toBeEnabled();
      await expect(results(page)).toContainText('Test of the version 3 draft');
      await expect(changed).toHaveCount(0);
      expect(asked.filter((a) => a.startsWith('POST '))).toEqual([
        `POST ${CONFIGS}/${id}/test-run`,
      ]);
      const looks = asked
        .filter((a) => a.endsWith('/test-results'))
        // The version it is compared with.
        .filter((a) => !a.includes('/config_2/'));
      // At least the two looks a test takes here: running, then finished.
      expect(looks.length).toBeGreaterThanOrEqual(2);
      expect(new Set(looks)).toEqual(
        new Set([`GET ${CONFIGS}/${id}/test-results`]),
      );
    };

    const nine = await draftWith('Nine paper boats.');
    await testOf(nine);
    const ten = await draftWith('Ten paper boats.');
    expect(ten).not.toBe(nine);
    await expect(results(page)).toContainText('Test of the version 3 draft');
    await expect(changed).toBeVisible();
    await testOf(ten);
    // The tests used the stored drafts.
    expect(sent).toEqual([
      'draft: Nine paper boats.',
      'draft: Ten paper boats.',
    ]);
  });

  test('a test that is refused leaves the last tested draft’s results on show, still said to be of an earlier draft (REQ-AIC-096, REQ-AIC-097)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    await prompt(page).fill('Nine paper boats.');
    await page.getByRole('button', { name: /^Test the draft/ }).click();
    await expect(results(page)).toContainText('Test of the version 3 draft');
    await prompt(page).fill('Ten paper boats.');
    await expect(draftState(page)).toHaveText('Draft saved');
    // Switched off since the page opened.
    await page.route('**/test-run', (route) =>
      route.fulfill({
        status: 409,
        contentType: 'application/problem+json',
        headers: { 'access-control-allow-origin': '*' },
        json: {
          type: 'about:blank',
          title: 'Conflict',
          status: 409,
          code: 'ai_check_off',
          detail: 'The AI check is off.',
        },
      }),
    );
    for (const name of [/^Test the draft/, 'Final check on 30']) {
      const refused = page.waitForResponse('**/test-run');
      await page.getByRole('button', { name }).click();
      await refused;
      await expect(page.locator('[data-tests-problem]')).toHaveText(
        'The AI check is off.',
      );
      await expect(results(page)).toContainText('Test of the version 3 draft');
      await expect(counts(page).first()).toContainText('2 of 4as expected');
      await expect(results(page).locator('[data-draft-changed]')).toBeVisible();
    }
  });

  test('a first look at a draft’s results that is answered after its test has finished doesn’t take them away (REQ-AIC-092, REQ-AIC-093)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    await expect(results(page)).toContainText('Test of version 2');
    let release = () => undefined as void;
    const released = new Promise<void>((done) => (release = done));
    let looks = 0;
    await page.route(`**${CONFIGS}/config_3/test-results`, async (route) => {
      const isFirst = ++looks === 1;
      const response = await route.fetch();
      if (isFirst) await released;
      await route.fulfill({ response });
    });
    const first = page.waitForRequest('**/config_3/test-results');
    await prompt(page).fill('Nine paper boats.');
    await page.getByRole('button', { name: /^Test the draft/ }).click();
    const look = await first;
    await expect(results(page)).toContainText('Test of the version 3 draft');
    release();
    await (await look.response())?.finished();
    // The page has dealt with the answer once it has drawn twice.
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
    await expect(results(page)).toContainText('Test of the version 3 draft');
    await expect(page.locator('[data-tests-none]')).toHaveCount(0);
  });

  test('a draft’s test that is already running is waited for, and can be started again after it (REQ-AIC-092)', async ({
    page,
  }) => {
    await open(page, 'admin-ai-clash', LIVE);
    await expect(results(page)).toContainText('Test of version 2');
    await prompt(page).fill('Nine paper boats.');
    const go = page.getByRole('button', { name: /^Test the draft/ });
    const refused = page.waitForResponse('**/test-run');
    await go.click();
    expect((await refused).status()).toBe(409);
    await expect(results(page)).toContainText('Test of the version 3 draft');
    await expect(go).toBeEnabled();
    await expect(
      page.getByRole('button', { name: 'Final check on 30' }),
    ).toBeEnabled();
  });

  test('a test another Admin has started is waited for, not started twice (REQ-AIC-092)', async ({
    page,
  }) => {
    await open(page, 'admin-ai-clash-ai-untested', LIVE);
    await expect(page.locator('[data-tests-none]')).toHaveText(
      'Version 2 has not been tested yet.',
    );
    const asked = asksOf(page);
    const release = await hold(page, '**/test-run');
    const go = page.getByRole('button', { name: /^Test version 2/ });
    await go.click();
    // Pressed again before the first press is answered: the mouse is where the button is.
    await expect(page.locator('[data-tests-progress]')).toBeVisible();
    await go.click({ force: true });
    await expect(go).toBeDisabled();
    release();
    await expect(page.locator('[data-tests-problem]')).toContainText(
      'This test is already running.',
    );
    await expect(
      page.getByRole('button', { name: /^Test version 2/ }),
    ).toBeDisabled();
    await expect(results(page)).toContainText('Test of version 2');
    await expect(page.locator('[data-tests-problem]')).toHaveCount(0);
    expect(asked.filter((a) => a.startsWith('POST '))).toEqual([
      'POST /v1/admin/rating-configs/config_2/test-run',
    ]);
  });

  /**
   * Every change of the results from now on, at each change of the page, before it is painted: "none"
   * while there are none to see, else which card it is (one drawn anew counts as another), where it is
   * and how high.
   */
  const watchResults = (page: Page) =>
    page.evaluate(() => {
      const seen: string[] = [];
      const cards: Element[] = [];
      Object.assign(window, { seen });
      const look = () => {
        // A page that is left is still in the document, hidden, with no size.
        const card = [
          ...document.querySelectorAll('[data-tests-results]'),
        ].find((el) => el.getClientRects().length > 0);
        if (card && !cards.includes(card)) cards.push(card);
        const { top = 0, height = 0 } = card?.getBoundingClientRect() ?? {};
        const now = card
          ? `card ${cards.indexOf(card) + 1} at ${Math.round(top + window.scrollY)}, ${Math.round(height)} high, of ${card.querySelector('h3 + *')?.textContent}`
          : 'none';
        if (now !== seen.at(-1)) seen.push(now);
      };
      new MutationObserver(look).observe(document, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      look();
    });
  const seenOf = (page: Page) =>
    page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  /** The results came once, and never went, changed place or height, or were drawn anew. */
  const ONCE = ['none', expect.stringMatching(/^card 1 at /)];

  const leave = async (page: Page) => {
    await menuLink(page, 'AI Test Dataset').click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'AI Test Dataset' }),
    ).toBeVisible();
  };
  /**
   * Holds what the page reads, each until it is asked for by name. Every answer differs from an earlier
   * one in a word the page shows, so that a test can wait until the page has drawn it.
   */
  async function holdReads(page: Page, shown: string, before: string) {
    /* eslint-disable @typescript-eslint/no-explicit-any -- the stub's answers, changed in place */
    const reads: Record<string, [string, (answer: any) => void]> = {
      aiSwitch: ['/v1/admin/ai-check', () => undefined],
      current: [`${CONFIGS}/current`, () => undefined],
      results: [
        `${CONFIGS}/${shown}/test-results`,
        ({ data }) => {
          for (const t of data) t.expectedNote = t.expectedNote.toUpperCase();
        },
      ],
      versions: [
        `${CONFIGS}?limit=50`,
        ({ data }) => {
          for (const v of data) v.principlesVersion = 9;
        },
      ],
      compared: [
        `${CONFIGS}/${before}/test-results`,
        ({ data }) => {
          for (const t of data) t.outcome = 'another';
        },
      ],
      story: [
        '/v1/moderation/stories/mod_written',
        (story) => {
          story.title = 'A title read again';
        },
      ],
    };
    /* eslint-enable @typescript-eslint/no-explicit-any */
    const releases: Record<string, () => void> = {};
    for (const [name, [path, change]] of Object.entries(reads)) {
      const released = new Promise<void>((done) => (releases[name] = done));
      await page.route(`**${path}`, async (route) => {
        await released;
        const response = await route.fetch();
        const json = await response.json();
        change(json);
        await route.fulfill({ response, json });
      });
    }
    return releases as Record<
      'aiSwitch' | 'current' | 'results' | 'versions' | 'compared' | 'story',
      () => void
    >;
  }
  const readAgain = {
    results: (page: Page) =>
      results(page)
        .getByText(/^A MADE-UP NOTE/)
        .first(),
    versions: (page: Page) =>
      page.locator('#version li', { hasText: 'principles v9' }).first(),
    compared: (page: Page, version: number) =>
      page.getByRole('tab', { name: `Changed since version ${version} (4)` }),
  };

  for (const what of ['version in use', 'draft'])
    test(`going Back to the page shows the test results of the ${what} once: they don’t go, change or move while it reads them again (REQ-AIC-093)`, async ({
      page,
    }) => {
      const isDraft = what === 'draft';
      await open(page, 'admin-ai', LIVE);
      if (isDraft) {
        await prompt(page).fill('Nine paper boats.');
        await page.getByRole('button', { name: /^Test the draft/ }).click();
        await expect(results(page)).toContainText('the version 3 draft');
      }
      const before = isDraft ? 2 : 1;
      await expect(
        page.getByRole('tab', { name: `Changed since version ${before}` }),
      ).toBeVisible();
      await expect(finder(page)).toHaveValue('A habit that became a faith');
      await leave(page);
      const release = await holdReads(
        page,
        `config_${before + 1}`,
        `config_${before}`,
      );
      await watchResults(page);
      await page.goBack();
      await expect(results(page)).toBeVisible();
      release.aiSwitch();
      // The story is asked for once the page has taken in the configuration.
      const asked = page.waitForRequest('**/v1/moderation/stories/mod_written');
      release.current();
      await asked;
      release.results();
      await expect(readAgain.results(page)).toBeVisible();
      release.versions();
      await expect(readAgain.versions(page)).toBeAttached();
      release.compared();
      await expect(readAgain.compared(page, before)).toBeVisible();
      release.story();
      await expect(finder(page)).toHaveValue('A title read again');
      expect(await seenOf(page)).toEqual(ONCE);
    });

  // Whichever of them is answered last, the results wait for it.
  for (const last of ['aiSwitch', 'versions', 'compared', 'story'] as const)
    test(`opening the page shows the test results once, whole, when ${last} is answered last (REQ-AIC-093)`, async ({
      page,
    }) => {
      // The page is opened by a link, so that it is watched from its first moment.
      await page.addInitScript(
        (s) => window.localStorage.setItem('e2e-session', s),
        `admin-ai-off-${randomUUID().slice(0, 8)}`,
      );
      await page.goto(`${WEB_SIGNED_IN_URL}/admin/ai-test-dataset`);
      const release = await holdReads(page, 'config_2', 'config_1');
      await watchResults(page);
      await menuLink(page, 'AI check').click();
      for (const [name, go] of Object.entries(release)) if (name !== last) go();
      // Drawn: the test stories, and all that is answered but for `last`.
      await expect(
        page.getByRole('button', { name: /^Test version 2/ }),
      ).toBeVisible();
      if (last !== 'aiSwitch')
        await expect(page.locator('[data-tests-off]')).toBeVisible();
      if (last !== 'versions')
        await expect(readAgain.versions(page)).toBeAttached();
      if (last !== 'story')
        await expect(finder(page)).toHaveValue('A title read again');
      release[last]();
      await expect(readAgain.compared(page, 1)).toBeVisible();
      await expect(page.locator('[data-tests-off]')).toBeVisible();
      await expect(finder(page)).toHaveValue('A title read again');
      expect(await seenOf(page)).toEqual(ONCE);
    });

  test('going Back after a test that ended meanwhile shows its results, never those before it (REQ-AIC-092, REQ-AIC-093)', async ({
    page,
  }) => {
    // The test runs for as long as this says, however often the page looks.
    let isRunning = true;
    await page.route(`**${CONFIGS}/config_2/test-results`, async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      const isNew = json.run && !json.run.startedAt.startsWith('2026-12-28');
      if (isNew && isRunning)
        Object.assign(json.run, { rated: 2, finished: false });
      await route.fulfill({ response, json });
    });
    await open(page, 'admin-ai', LIVE);
    await expect(results(page)).toContainText('28 Dec 2026');
    await page.getByRole('button', { name: /^Test version 2/ }).click();
    const progress = page.locator('[data-tests-progress]');
    await expect(progress).toContainText('The test is running: 2 of 4');
    await leave(page);
    isRunning = false;
    const release = {
      current: await hold(page, `**${CONFIGS}/current`),
      results: await hold(page, `**${CONFIGS}/config_2/test-results`),
    };
    await watchResults(page);
    await page.goBack();
    await expect(progress).toBeVisible();
    const asked = page.waitForRequest('**/v1/moderation/stories/mod_written');
    release.current();
    await asked;
    release.results();
    await expect(results(page)).toBeVisible();
    await expect(progress).toHaveCount(0);
    expect(await seenOf(page)).toEqual(ONCE);
    await expect(results(page)).not.toContainText('28 Dec 2026');
  });

  const pickTestStory = async (page: Page) => {
    await finder(page).fill('kettle');
    await page.getByRole('option', { name: /A kettle/ }).click();
    await expect(finder(page)).toHaveValue('A kettle that never was');
  };
  /** Notes every read of api-admin from the page's first moment, for `renewSession`. */
  const noteReads = (page: Page) =>
    page.addInitScript(() => {
      const reads = { onWay: 0, configuration: 0 };
      Object.assign(window, { reads });
      const { fetch } = window;
      window.fetch = async (...args) => {
        const url = String(args[0]);
        if (!url.includes('/v1/')) return fetch(...args);
        if (url.endsWith('/rating-configs/current')) reads.configuration++;
        reads.onWay++;
        try {
          const response = await fetch(...args);
          await response.clone().text();
          return response;
        } finally {
          reads.onWay--;
        }
      };
    });
  /**
   * Renews the session: the header gives a new getToken and the page is drawn again with it. Then waits
   * until the page has drawn all that it asked for because of that. Gives how often the page has read its
   * configuration.
   */
  const renewSession = (page: Page) =>
    page.evaluate(async () => {
      const { reads } = window as unknown as {
        reads: { onWay: number; configuration: number };
      };
      const drawn = () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        );
      const { dataset } = document.documentElement;
      const before = dataset.e2eRenewals;
      window.dispatchEvent(new Event('e2e-renew-session'));
      while (dataset.e2eRenewals === before) await drawn();
      // What an answer starts is asked for before the next frames.
      do await drawn();
      while (reads.onWay > 0);
      await drawn();
      return reads.configuration;
    });
  // `ai-fresh`: no story has ever been checked, so the map opens empty. The last one is dev after a reset:
  // no rating of any kind, and only test stories are sent to the AI.
  for (const who of [
    'admin-ai',
    'moderator-ai',
    'admin-ai-fresh',
    'moderator-ai-fresh',
    'admin-ai-tests-only-ai-fresh-ai-untested',
  ])
    for (const [what, words, title] of [
      ['a submitted story', 'night', 'The night I stopped running'],
      ['a test story', 'kettle', 'A kettle that never was'],
    ])
      test(`${what} picked in the search stays on the map when the session is renewed, as ${who} (REQ-AIC-079)`, async ({
        page,
      }) => {
        await noteReads(page);
        await open(page, who, LIVE);
        if (who.includes('ai-fresh'))
          await expect(scores(page)).toContainText(
            'No story has been checked yet.',
          );
        else
          await expect(finder(page)).toHaveValue('A habit that became a faith');
        await finder(page).fill(words);
        await page.getByRole('option', { name: title }).click();
        const shown = page.locator('[data-tube-map-title]');
        await expect(shown).toHaveText(title);
        const reads = await renewSession(page);
        // At once, with no wait for it to come back.
        expect(await shown.allTextContents()).toEqual([title]);
        expect(await finder(page).inputValue()).toBe(title);
        expect(reads).toBe(1);
      });

  /** What the map shows as the page is left, other than what Back opens it on. */
  const LEFT: Record<string, [string, (page: Page) => Promise<void>]> = {
    'a picked test story, while submitted stories aren’t sent to the AI': [
      'admin-ai-tests-only',
      pickTestStory,
    ],
    'a picked test story, as a Moderator': ['moderator-ai', pickTestStory],
    'a story rated in fewer areas than the one checked last': [
      'admin-ai',
      async (page) => {
        await page.route('**/v1/moderation/stories/mod_video', async (r) => {
          const response = await r.fetch();
          const json = await response.json();
          const rating = { at: '2026-12-28T03:00:00.000Z', error: null };
          const areas = [{ key: 'area-one', title: 'Area one', score: 60 }];
          json.aiCheck = {
            state: 'rated',
            resumesOn: null,
            runs: [
              {
                ...rating,
                id: 'rating_few',
                configVersion: 1,
                main: 60,
                areas,
              },
            ],
          };
          await r.fulfill({ response, json });
        });
        await finder(page).fill('/moderation/mod_video');
        await expect(
          map(page).getByRole('link', {
            name: 'Main rating: 60%, lowest stop',
          }),
        ).toBeVisible();
      },
    ],
    'the scores of a draft that was changed since': [
      'admin-ai',
      async (page) => {
        await prompt(page).fill('Nine paper boats.');
        await page
          .getByRole('button', { name: 'Check with the draft' })
          .click();
        await expect(scores(page)).toContainText('the version 3 draft');
        await prompt(page).fill('Ten paper boats.');
        await expect(page.locator('[data-draft-changed]')).toBeVisible();
        await expect(draftState(page)).toHaveText('Draft saved');
      },
    ],
  };
  for (const [what, [who, show]] of Object.entries(LEFT))
    test(`going Back to a map left with ${what}, shows the test results once, after the map (REQ-AIC-009, REQ-AIC-093)`, async ({
      page,
    }) => {
      await open(page, who, LIVE);
      await expect(
        page.getByRole('tab', { name: 'Changed since version 1' }),
      ).toBeVisible();
      await show(page);
      await leave(page);
      const release = await holdReads(page, 'config_2', 'config_1');
      await watchResults(page);
      await page.goBack();
      const asked = page.waitForRequest('**/v1/moderation/stories/mod_written');
      for (const [name, go] of Object.entries(release))
        if (name !== 'story') go();
      await asked;
      await expect.soft(page.getByText('Loading the results…')).toBeVisible();
      release.story();
      await expect(finder(page)).toHaveValue('A title read again');
      await expect(readAgain.results(page)).toBeVisible();
      await expect(readAgain.compared(page, 1)).toBeVisible();
      expect(await seenOf(page)).toEqual(ONCE);
    });

  for (const how of ['fails', 'gets no answer'])
    test(`going Back shows the test results also when reading the map’s story ${how} (REQ-AIC-093)`, async ({
      page,
    }) => {
      await page.clock.install();
      await open(page, 'admin-ai-tests-only', LIVE);
      await expect(results(page)).toBeVisible();
      await pickTestStory(page);
      await leave(page);
      const story = '**/v1/moderation/stories/mod_written';
      await page.route(story, (route) =>
        how === 'fails' ? route.abort() : undefined,
      );
      await watchResults(page);
      const asked = page.waitForRequest(story);
      await page.goBack();
      await asked;
      // Longer than the page waits for any answer.
      if (how === 'gets no answer') await page.clock.runFor(31_000);
      await expect(page.locator('[data-map-problem]')).toBeVisible();
      await expect(results(page)).toBeVisible();
      expect(await seenOf(page)).toEqual(ONCE);
    });

  test('going Back keeps what was typed but can’t be stored, and the map opens on the story checked last, read again (REQ-AIC-009, REQ-AIC-077)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    await expect(scores(page)).toContainText('28 Dec 2026, 03:00');
    await prompt(page).fill('');
    await finder(page).fill('kettle');
    await page.getByRole('option', { name: /A kettle/ }).click();
    await expect(finder(page)).toHaveValue('A kettle that never was');
    await leave(page);
    const release = await holdReads(page, 'config_2', 'config_1');
    for (const go of Object.values(release)) go();
    await page.goBack();
    await expect(finder(page)).toHaveValue('A title read again');
    await expect(prompt(page)).toHaveValue('');
    await expect(
      page.getByRole('heading', { level: 1, name: DRAFT }),
    ).toBeVisible();
  });

  /** Left with a map that the results wait for, so that the notice has to let them show. */
  for (const [what, words] of [
    ['a stored edit', 'Ten paper boats.'],
    ['an edit that can’t be stored', ''],
  ])
    test(`going Back with ${what}, after another Admin saved a version, asks to reload and keeps it on top of that one (REQ-AIC-082)`, async ({
      page,
    }) => {
      await open(page, 'admin-ai-overtaken', LIVE);
      await expect(results(page)).toBeVisible();
      await pickTestStory(page);
      await prompt(page).fill(words);
      if (words) await expect(draftState(page)).toHaveText('Draft saved');
      await leave(page);
      await page.goBack();
      const stale = page.locator('[data-save-status="stale"]');
      await expect(stale).toBeVisible();
      await expect(results(page)).toBeVisible();
      await expect(prompt(page)).toHaveValue(words);
      await stale.getByRole('button', { name: 'Reload' }).click();
      await expect(
        page.getByRole('heading', { level: 1, name: 'AI check · v4 Draft' }),
      ).toBeVisible();
      await expect(page.locator('#version')).toContainText(
        'by other-admin@heisreal.today',
      );
      await expect(prompt(page)).toHaveValue(words);
    });

  test('going Back with nothing typed, after another Admin saved a version, shows that one straight away (REQ-AIC-082)', async ({
    page,
  }) => {
    await open(page, 'admin-ai-overtaken', LIVE);
    await expect(results(page)).toBeVisible();
    await leave(page);
    await page.goBack();
    await expect(
      page.getByRole('heading', { level: 1, name: 'AI check · v3 Live' }),
    ).toBeVisible();
    await expect(prompt(page)).toHaveValue('Another Admin’s made-up prompt.');
    await expect(page.locator('#version')).toContainText(
      'by other-admin@heisreal.today',
    );
    await expect(page.locator('[data-save-status]')).toHaveCount(0);
    await expect(saveBar(page)).toHaveCount(0);
  });

  test('a Moderator reads the results of the version in use and can start no test (REQ-AIC-007, REQ-AIC-095)', async ({
    page,
  }) => {
    const tested: string[] = [];
    page.on('request', (r) => {
      const of = /([^/]+)\/test-results$/.exec(r.url());
      if (r.method() === 'GET' && of) tested.push(of[1]);
    });
    const asked = asksOf(page);
    await open(page, 'moderator-ai', LIVE);
    await expect(results(page)).toContainText('Test of version 2');
    await expect(counts(page).first()).toContainText('more than version 1');
    await expect(
      page.getByRole('button', { name: /^(Test|Final check)/ }),
    ).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(/draft/i);
    // The saved versions' results only, and nothing sent.
    expect(new Set(tested)).toEqual(new Set(['config_2', 'config_1']));
    expect(asked.filter((a) => !a.startsWith('GET '))).toEqual([]);
  });

  const testButtons = (page: Page) =>
    page.getByRole('button', { name: /^(Test|Final check)/ });
  const off = (page: Page) => page.locator('[data-tests-off]');

  test('while test stories aren’t sent to the AI, no test can be started and the page says the check is off; the results stay (REQ-AIC-096)', async ({
    page,
  }) => {
    await open(page, 'admin-ai-off', LIVE);
    await expect(off(page)).toHaveText('The AI check is off.');
    await expect(testButtons(page)).toHaveText([
      'Test version 2 on 4 test stories',
      'Final check on 30',
    ]);
    for (const button of await testButtons(page).all())
      await expect(button).toBeDisabled();
    await expect(results(page)).toBeVisible();
  });

  test('while only submitted stories aren’t sent to the AI, a test can be started (REQ-AIC-096)', async ({
    page,
  }) => {
    await open(page, 'admin-ai-tests-only', LIVE);
    await expect(off(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'Final check on 30' }).click();
    await expect(page.locator('[data-final-check]')).toContainText(
      'Final check of version 2',
    );
  });

  test('when the page can’t read whether test stories are sent to the AI, a test that is refused says why (REQ-AIC-096)', async ({
    page,
  }) => {
    await page.route('**/v1/admin/ai-check', (r) => r.abort());
    await open(page, 'admin-ai-off', LIVE);
    await page.getByRole('button', { name: /^Test version 2/ }).click();
    await expect(page.locator('[data-tests-problem]')).toHaveText(
      'The AI check is off.',
    );
    await expect(results(page)).toBeVisible();
  });

  test('with no test stories there is no test to start, and the page says so (REQ-AIC-092)', async ({
    page,
  }) => {
    await open(page, 'admin-ai-empty', LIVE);
    await expect(
      page.getByText('There are no test stories here yet.'),
    ).toBeVisible();
    await expect(testButtons(page)).toHaveCount(0);
  });

  test('results that can’t be loaded are said, and asked for again', async ({
    page,
  }) => {
    const all = '**/v1/admin/rating-configs/*/test-results';
    await page.route(all, (r) => r.abort());
    await open(page, 'admin-ai', LIVE);
    const problem = page.locator('[data-tests-problem]');
    await expect(problem).toContainText('We couldn’t reach He Is Real');
    await page.unroute(all);
    await problem.getByRole('button', { name: 'Try again' }).click();
    await expect(results(page)).toBeVisible();
  });
});
