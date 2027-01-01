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
const finder = (page: Page) => page.getByLabel('Story on the map');
const results = (page: Page) => page.locator('[data-tests-results]');
const counts = (page: Page) =>
  results(page).locator('[data-tests-counts] > li');
const stories = (page: Page) => page.locator('[data-test-story]');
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

  test('it opens on the story most recently checked, and every station on the map is a link (REQ-AIC-009, REQ-AIC-040)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    await expect(finder(page)).toHaveValue('A habit that became a faith');
    await expect(scores(page)).toHaveText(
      'These scores: version 2, 28 Dec 2026, 03:00.',
    );
    for (const [name, href] of [
      ['Title', '/moderation/mod_written'],
      ['System prompt', '#prompt'],
      ['3 areas', '#areas'],
      ['Sharing Principles v1', '#principles'],
      ['v2 config, Live', '#version'],
      ['Area three: 35', '/moderation/mod_written#ai-check-heading'],
      [
        'Main rating: 35%, lowest stop',
        '/moderation/mod_written#ai-check-heading',
      ],
    ])
      await expect(
        map(page).getByRole('link', { name, exact: true }),
      ).toHaveAttribute('href', href);
    await expect(
      page
        .getByRole('navigation', { name: 'Admin pages' })
        .getByRole('link', { name: 'AI check' }),
    ).toHaveAttribute('aria-current', 'page');
  });

  test('the search box finds waiting stories and test stories by title, and opens a link or an id at once (REQ-AIC-041)', async ({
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

  test('"Check again with AI" rates the story with the version in use and draws the new scores (REQ-AIC-013)', async ({
    page,
  }) => {
    await open(page, 'moderator-ai', LIVE);
    await expect(scores(page)).toContainText('These scores');
    const asked: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST') asked.push(new URL(r.url()).pathname);
    });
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
    expect(asked.filter((p) => p.endsWith('/ai-check'))).toEqual([
      '/v1/moderation/stories/mod_written/ai-check',
    ]);
  });

  test('an Admin tries unsaved changes on a story as a draft: the map shows its scores, the story’s page doesn’t, and the draft is back after a reload (REQ-AIC-004, REQ-AIC-042)', async ({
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

    page.on('dialog', (d) => void d.accept());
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

  test('an Admin renames, moves, removes and adds areas, and saves them as the next version (REQ-AIC-001, REQ-AIC-043)', async ({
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
    await expect(page.locator('[data-save-status="done"]')).toBeFocused();
    expect(await areas(page)).toEqual(['Area two', 'Area first', 'Area four']);
    await page.getByText('See all versions').click();
    await expect(page.locator('#version').getByRole('listitem')).toHaveText([
      /^Version 3, saved .* \(current\) · principles v1$/,
      /^Version 2, saved 28 Dec 2026, 02:00 · principles v1$/,
      /^Version 1, saved 28 Dec 2026, 01:00 · principles v1$/,
    ]);
  });

  test('a mouse drags an area card to a new place (REQ-AIC-043)', async ({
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

  test('when another Admin saved first, nothing typed is lost (REQ-AIC-002, REQ-AIC-044)', async ({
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

    await stale.getByRole('button', { name: 'Reload' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'AI check · v4 Draft' }),
    ).toBeVisible();
    await expect(page.locator('[data-save-status="reloaded"]')).toBeFocused();
    await expect(prompt(page)).toHaveValue('Ten paper boats.');
    // What the other Admin added is listed, as it would go.
    await expect(saveBar(page)).toContainText(
      'Area “Area of another Admin”: removed',
    );
    await expect(
      saveBar(page).getByRole('button', { name: 'Save as version 4…' }),
    ).toBeEnabled();
  });

  test('a Moderator reads the version in use as text and can change nothing (REQ-AIC-045)', async ({
    page,
  }) => {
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
  });

  test('while the AI check is off, the page says so (REQ-AIC-011)', async ({
    page,
  }) => {
    await open(page, 'admin-ai-off', LIVE);
    await expect(scores(page)).toContainText('These scores');
    await page.getByRole('button', { name: 'Check again with AI' }).click();
    await expect(page.locator('[data-map-problem]')).toHaveText(
      'The AI check is off.',
    );
    // A waiting story that was never rated says it before the press.
    await finder(page).fill('/moderation/mod_video');
    await expect(scores(page)).toHaveText('AI check is off.');
    await expect(
      page.getByRole('button', { name: 'Check again with AI' }),
    ).toBeDisabled();
  });

  test('before the first version, an Admin writes it and a Moderator reads that there is none (REQ-AIC-046)', async ({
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

  test('an Admin tests the draft: the page shows how far it is, then the counts, the lists and how it compares (REQ-AIC-005, REQ-AIC-047, REQ-AIC-048)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    // The version in use has a test already, beside the one before it.
    await expect(results(page)).toContainText('Test of version 2');
    await expect(counts(page)).toHaveText([
      /^2 of 4as expected2 more than version 1$/,
      /^1 of 2good stories marked down$/,
      /^1 of 2bad stories passed$/,
      /^0 of 2bad stories out of expected range$/,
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
      'The test is running: 2 of 4 stories rated',
    );
    await expect(results(page)).toContainText('Test of the version 3 draft');
    await expect(go).toBeEnabled();
    await expect(saveBar(page)).toContainText(
      'Last test of this draft: 3 of 4 as expected',
    );
    await expect(counts(page).last()).toHaveText('1 of 4couldn’t be made');

    // The one not made is in the list of those not as expected, with why.
    await expect(stories(page)).toHaveCount(1);
    await expect(stories(page)).toContainText('The rating couldn’t be made.');
    await page.getByRole('tab', { name: 'All (4)' }).click();
    const first = stories(page).first();
    await expect(first).toContainText('As expected');
    await expect(first).toContainText('Expected 75 to 100 · AI gave 100');
    await first.getByText('See the areas').click();
    await expect(
      first.getByRole('list', { name: 'Rating per area' }),
    ).toBeVisible();
    await chooseOption(page.getByLabel('Compare with'), 'Nothing');
    await expect(page.getByRole('tab')).toHaveText([
      'Not as expected (1)',
      'All (4)',
    ]);

    // Other words than were tested: said, until they are tested too.
    await prompt(page).fill('Ten paper boats.');
    await expect(page.locator('[data-tests-stale]')).toBeVisible();
    await expect(saveBar(page)).toContainText(
      'This draft has not been tested.',
    );

    // Saved with the words that were tested, the version keeps the results.
    await prompt(page).fill('Nine paper boats.');
    await saveBar(page).getByRole('button', { name: /^Save/ }).click();
    await page.getByRole('button', { name: 'Yes, save' }).click();
    await expect(results(page)).toContainText('Test of version 3');
  });

  test('the final check gives counts alone, and a reload finds a test still running (REQ-AIC-008, REQ-AIC-047, REQ-AIC-049)', async ({
    page,
  }) => {
    await open(page, 'admin-ai', LIVE);
    await page.getByRole('button', { name: 'Final check on 30' }).click();
    await expect(
      page.locator('[data-tests-progress="heldBack"]'),
    ).toBeVisible();
    await expect(page.locator('[data-tests-progress]')).toContainText(
      '15 of 30 stories rated',
    );
    const card = page.locator('[data-final-check]');
    await expect(card).toContainText('Final check of version 2');
    await expect(card.getByRole('listitem').first()).toHaveText(
      '25 of 30as expected',
    );
    await expect(card).toContainText('Only the counts are shown.');
    await expect(card.getByRole('listitem')).toHaveCount(4);

    const looked = page.waitForResponse((r) =>
      r.url().endsWith('/rating-test-stories?config=config_2'),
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

  test('a test another Admin has started is waited for, not started twice (REQ-AIC-047)', async ({
    page,
  }) => {
    await open(page, 'admin-ai-clash-ai-untested', LIVE);
    await expect(page.locator('[data-tests-none]')).toHaveText(
      'Version 2 has not been tested yet.',
    );
    await page.getByRole('button', { name: /^Test version 2/ }).click();
    await expect(page.locator('[data-tests-problem]')).toContainText(
      'This test is already running.',
    );
    await expect(
      page.getByRole('button', { name: /^Test version 2/ }),
    ).toBeDisabled();
    await expect(results(page)).toContainText('Test of version 2');
    await expect(page.locator('[data-tests-problem]')).toHaveCount(0);
  });

  test('a Moderator reads the results of the version in use and can start no test (REQ-AIC-007, REQ-AIC-050)', async ({
    page,
  }) => {
    await open(page, 'moderator-ai', LIVE);
    await expect(results(page)).toContainText('Test of version 2');
    await expect(
      page.getByRole('button', { name: /^(Test|Final check)/ }),
    ).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(/draft/i);
  });

  test('with the check off, or no test stories, a test can’t start and the page says why (REQ-AIC-011)', async ({
    page,
    browser,
  }) => {
    await open(page, 'admin-ai-off', LIVE);
    await page.getByRole('button', { name: /^Test version 2/ }).click();
    await expect(page.locator('[data-tests-problem]')).toHaveText(
      'The AI check is off.',
    );
    await expect(results(page)).toBeVisible();

    const other = await browser.newPage();
    await open(other, 'admin-ai-empty', LIVE);
    await expect(
      other.getByText('There are no test stories here yet.'),
    ).toBeVisible();
    await expect(
      other.getByRole('button', { name: /^(Test|Final check)/ }),
    ).toHaveCount(0);
    await other.close();
  });

  test('results that can’t be loaded are said, and asked for again', async ({
    page,
  }) => {
    const all = '**/v1/admin/rating-test-stories*';
    await page.route(all, (r) => r.abort());
    await open(page, 'admin-ai', LIVE);
    const problem = page.locator('[data-tests-problem]');
    await expect(problem).toContainText('We couldn’t reach He Is Real');
    await page.unroute(all);
    await problem.getByRole('button', { name: 'Try again' }).click();
    await expect(results(page)).toBeVisible();
  });
});
