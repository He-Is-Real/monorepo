import { randomUUID } from 'node:crypto';
import { expect, type Page, test } from './policy-watch';
import { BEHAVIOUR_DEVICES, SCREENSHOT_DEVICES } from './devices';
import { expectAllTargets, expectNoHorizontalOverflow } from './helpers';
import { WEB_SIGNED_IN_URL } from './servers';

// /admin/ai-test-dataset: Moderators and Admins set the range and the note of each test story. The page
// fits every device; the behaviour runs on one phone and one desktop. The stub api-admin
// (stub-ai-dataset.mjs) keeps each test's stories apart by its session, and holds only nonsense.

const ROUTE = '/v1/admin/rating-test-stories';
const PAGE = `${WEB_SIGNED_IN_URL}/admin/ai-test-dataset`;

async function useSession(page: Page, who: string) {
  await page.addInitScript(
    (s) => window.localStorage.setItem('e2e-session', s),
    `${who}-${randomUUID().slice(0, 8)}`,
  );
}
/** Opens the page as `who`, a session name's start, with its list loaded. */
async function open(page: Page, who = 'moderator-ai') {
  await useSession(page, who);
  await page.goto(PAGE);
  await expect(rows(page).first()).toBeVisible();
}
const rows = (page: Page) => page.locator('[data-dataset-story]');
const titles = (page: Page) => page.locator('[data-dataset-open]');
const filter = (page: Page, name: string) =>
  page.getByRole('button', { name: new RegExp(`^${name} \\d+$`) });
const count = (page: Page) => page.locator('[data-dataset-count]');

/** One story's row and, while it is open, its form. */
function storyOf(page: Page, id: string) {
  const row = page.locator(`[data-dataset-story="${id}"]`);
  return {
    row,
    title: row.locator('[data-dataset-open]'),
    range: row.locator('[data-dataset-range]'),
    group: row.locator('[data-dataset-group]'),
    noteSaved: row.locator('[data-dataset-note]'),
    unsaved: row.getByText('Not saved', { exact: true }),
    words: row.locator('[data-dataset-words]'),
    lowest: row.getByLabel('Lowest'),
    highest: row.getByLabel('Highest'),
    note: row.getByLabel('Note', { exact: true }),
    status: row.locator('[data-dataset-status]'),
    last: row.locator('[data-dataset-last]'),
    cover: row.locator('[data-dataset-cover]'),
    ratings: row
      .getByRole('list', { name: 'AI ratings' })
      .getByRole('listitem'),
    button: (name: string) => row.getByRole('button', { name, exact: true }),
  };
}
/** What the page sends and asks of the dataset from now on. */
function asksOf(page: Page): string[] {
  const asked: string[] = [];
  page.on('request', (r) => {
    const { pathname } = new URL(r.url());
    if (pathname.startsWith(ROUTE) && r.method() !== 'OPTIONS')
      asked.push(
        [r.method(), pathname.slice(ROUTE.length), r.postData()]
          .filter(Boolean)
          .join(' '),
      );
  });
  return asked;
}

test('/admin/ai-test-dataset fits with 44 px targets, with 100 stories, one open and wrong', async ({
  page,
}, info) => {
  await open(page, 'admin-ai-many');
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
  const story = storyOf(page, 'ts_many_1');
  await story.title.click();
  await expect(story.words).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
  await story.button('Show the AI ratings').click();
  await expect(story.ratings).toHaveCount(12);
  await story.lowest.fill('80');
  await story.note.fill('');
  await expect(story.row.getByRole('alert')).toHaveCount(2);
  // Nothing sticks out of the form's own panel, which the page's gutter would hide.
  const out = await story.row.locator('[data-dataset-form]').evaluate((el) => {
    const { left, right } = el.getBoundingClientRect();
    return [...el.querySelectorAll('*')]
      .filter((e) => {
        const box = e.getBoundingClientRect();
        return box.left < left - 1 || box.right > right + 1;
      })
      .map((e) => e.outerHTML.slice(0, 80));
  });
  expect(out).toEqual([]);
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
  if (SCREENSHOT_DEVICES.includes(info.project.name))
    await page.screenshot({
      path: `test-output/e2e/screenshots/${info.project.name}/light-ai-test-dataset.jpg`,
      fullPage: true,
      type: 'jpeg',
      scale: 'css',
      quality: 50,
    });
});

test.describe('/admin/ai-test-dataset', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop',
    );
  });

  for (const who of ['moderator-ai', 'admin-ai'])
    test(`${who} finds the page in the staff menu and reads every story’s range and note, each labelled as in the validation set or the training set (REQ-AIC-075, REQ-AIC-098, REQ-MOD-018)`, async ({
      page,
    }) => {
      await useSession(page, who);
      const asked = asksOf(page);
      await page.goto(`${WEB_SIGNED_IN_URL}/admin`);
      await page
        .getByRole('navigation', { name: 'Admin pages' })
        .getByRole('link', { name: 'AI Test Dataset' })
        .click();
      await expect(
        page.getByRole('heading', { level: 1, name: 'AI Test Dataset' }),
      ).toBeVisible();
      await expect(titles(page)).toHaveText([
        'The lantern in the made-up hall',
        'A kettle that never was',
        'Bridge of nonsense',
        'Waiting for a pretend bus',
        'The spoon nobody made',
        'A ladder to a pretend moon',
      ]);
      await expect(count(page)).toHaveText('6 stories.');
      for (const [id, format, range, group] of [
        ['ts_lantern', 'Written', '75 to 90', 'Should pass'],
        ['ts_kettle', 'Video', '0 to 24', 'Clear fail'],
        ['ts_bridge', 'Audio', '31 to 74', 'Marginal'],
      ]) {
        const story = storyOf(page, id);
        await expect(story.row).toContainText(format);
        await expect(story.range).toHaveText(range);
        await expect(story.group).toHaveText(group);
      }
      await expect(storyOf(page, 'ts_kettle').noteSaved).toHaveText(
        'Note: A made-up note about a kettle that never was.',
      );
      for (const [label, ids] of [
        ['Validation set', ['ts_kept_spoon', 'ts_kept_ladder']],
        [
          'Training set',
          ['ts_lantern', 'ts_kettle', 'ts_bridge', 'ts_waiting'],
        ],
      ] as const) {
        const tag = page.getByText(label, { exact: true });
        await expect(rows(page).filter({ has: tag })).toHaveCount(ids.length);
        for (const id of ids)
          await expect(
            storyOf(page, id).row.getByText(label, { exact: true }),
          ).toBeVisible();
      }
      // The list, and no story's words before one is opened.
      expect([...new Set(asked)]).toEqual(['GET']);
    });

  test('someone who isn’t staff is refused (REQ-AIC-098)', async ({ page }) => {
    await useSession(page, 'user');
    await page.goto(PAGE);
    await expect(page.locator('[data-admin-refused]')).toHaveText(
      'This page is for moderators.',
    );
  });

  test('a search and a filter narrow the list together (REQ-AIC-099)', async ({
    page,
  }) => {
    await open(page);
    for (const [name, held, found] of [
      ['Should pass', 3, ['lantern', 'bus', 'spoon']],
      ['Marginal', 1, ['Bridge']],
      ['Clear fail', 2, ['kettle', 'ladder']],
      ['Validation set', 2, ['spoon', 'ladder']],
    ] as const) {
      const chip = filter(page, name);
      await expect(chip).toHaveAccessibleName(`${name} ${held}`);
      await chip.click();
      await expect(chip).toHaveAttribute('aria-pressed', 'true');
      await expect(titles(page)).toHaveText(found.map((t) => new RegExp(t)));
      await expect(count(page)).toHaveText(
        `${held} of 6 stories ${held === 1 ? 'matches' : 'match'}.`,
      );
    }
    const search = page.getByLabel('Search titles');
    await search.fill(' LADDER ');
    await expect(titles(page)).toHaveText(['A ladder to a pretend moon']);
    await filter(page, 'Should pass').click();
    await expect(rows(page)).toHaveCount(0);
    await expect(page.locator('[data-dataset-none]')).toHaveText(
      'No story matches. Clear the search or choose “All”.',
    );
    await search.fill('');
    await filter(page, 'All').click();
    await expect(rows(page)).toHaveCount(6);
  });

  test('100 stories show 20 at a time, and every one that matches a filter (REQ-AIC-098, REQ-AIC-099)', async ({
    page,
  }) => {
    await open(page, 'moderator-ai-many');
    await expect(count(page)).toHaveText('100 stories.');
    for (const shown of [20, 40, 60, 80]) {
      await expect(rows(page)).toHaveCount(shown);
      await page.getByRole('button', { name: 'Show 20 more' }).click();
      await expect(titles(page).nth(shown)).toBeFocused();
    }
    await expect(rows(page)).toHaveCount(100);
    await expect(page.getByRole('button', { name: /^Show \d/ })).toHaveCount(0);
    await filter(page, 'Validation set').click();
    await expect(rows(page)).toHaveCount(30);
  });

  test('one story is open at a time, with its words and who last changed it (REQ-AIC-100, REQ-AIC-072)', async ({
    page,
  }) => {
    await open(page);
    const asked = asksOf(page);
    const lantern = storyOf(page, 'ts_lantern');
    const kettle = storyOf(page, 'ts_kettle');
    const bridge = storyOf(page, 'ts_bridge');
    await lantern.title.click();
    await expect(lantern.title).toHaveAttribute('aria-expanded', 'true');
    await expect(lantern.words).toContainText('The story');
    await expect(lantern.words).toContainText('Part 2. Purple ladders hum');
    await expect(lantern.last).toHaveText('Not changed since it was added.');

    await kettle.title.click();
    await expect(lantern.title).toHaveAttribute('aria-expanded', 'false');
    await expect(lantern.words).toHaveCount(0);
    await expect(kettle.words).toContainText(
      'The words of the video, which is what the AI reads.',
    );
    await expect(kettle.words.getByRole('listitem').nth(1)).toHaveText(
      /^0:14\s*Part 2\./,
    );
    await expect(kettle.last).toHaveText(
      'Last changed by other-moderator@heisreal.today, 20 Dec 2026, 15:40.',
    );

    // Changed by someone whose address can't be said.
    await bridge.title.click();
    await expect(bridge.words).toContainText('The words of the recording');
    await expect(bridge.last).toHaveText('Last changed 21 Dec 2026, 09:05.');
    await bridge.title.click();
    await expect(bridge.words).toHaveCount(0);
    expect(asked).toEqual([
      'GET /ts_lantern',
      'GET /ts_kettle',
      'GET /ts_bridge',
    ]);
  });

  test('a quick choice and a new note are saved, and only they are sent (REQ-AIC-072, REQ-AIC-102)', async ({
    page,
  }) => {
    await open(page);
    const { title, lowest, highest, note, status, last, button, ...story } =
      storyOf(page, 'ts_kettle');
    await filter(page, 'Clear fail').click();
    await title.click();
    await expect(button('Save')).toBeDisabled();
    await expect(button('Clear fail 0 to 30')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await button('Should pass 75 to 100').click();
    await expect(lowest).toHaveValue('75');
    await expect(highest).toHaveValue('100');
    await expect(
      story.row.getByRole('img', {
        name: 'The range 75 to 100 on a line from 0 to 100',
      }),
    ).toBeVisible();
    await expect(story.row).toContainText(
      'A rating from 75 to 100 is “as expected”. With a lowest of 75 or more, this counts as a story that should pass.',
    );
    await expect(status).toContainText('You have changed the range.');
    await note.fill('  A newer made-up note. ');
    await expect(status).toContainText(
      'You have changed the range and the note.',
    );

    const asked = asksOf(page);
    await button('Save').click();
    await expect(status).toHaveText(
      'Saved Tests run from now on use this range.',
    );
    await expect(status).toBeFocused();
    await expect(page.locator('[data-dataset-saved]')).toContainText(
      '“A kettle that never was” now expects 75 to 100.',
    );
    expect(asked).toEqual([
      'PATCH /ts_kettle {"expected":{"min":75,"max":100},"expectedNote":"A newer made-up note."}',
      'GET /ts_kettle',
    ]);
    // It stays in view under the filter it was found with, until that changes.
    await expect(story.range).toHaveText('75 to 100');
    await expect(story.group).toHaveText('Should pass');
    await expect(story.noteSaved).toHaveText('Note: A newer made-up note.');
    await expect(story.unsaved).toHaveCount(0);
    await expect(last).toContainText(
      'Last changed by e2e-moderator@heisreal.today, ',
    );
    await filter(page, 'Marginal').click();
    await filter(page, 'Clear fail').click();
    await expect(story.row).toHaveCount(0);

    // A second save follows the first, and sends the note alone.
    await filter(page, 'All').click();
    await note.fill('Nonsense once more.');
    await button('Save').click();
    await expect(status).toContainText('Saved');
    expect(asked[2]).toBe(
      'PATCH /ts_kettle {"expectedNote":"Nonsense once more."}',
    );
    await page.reload();
    await expect(story.range).toHaveText('75 to 100');
    await expect(story.noteSaved).toHaveText('Note: Nonsense once more.');
  });

  test('a story in the validation set is changed like the rest, and its note’s hint says it shows only here (REQ-AIC-008, REQ-AIC-075)', async ({
    page,
  }) => {
    await open(page, 'admin-ai');
    const story = storyOf(page, 'ts_kept_ladder');
    await story.title.click();
    await expect(story.note).toHaveAccessibleDescription(
      'Why we expect this range. It is shown only on this page, as the final check gives counts and no stories, and never sent to the AI.',
    );
    await story.highest.fill('20');
    await story.button('Save').click();
    await expect(story.status).toContainText('Saved');
    await expect(story.range).toHaveText('0 to 20');

    const working = storyOf(page, 'ts_lantern');
    await working.title.click();
    await expect(working.note).toHaveAccessibleDescription(
      'Why we expect this range. It is shown beside a test result and never sent to the AI.',
    );
  });

  test('a wrong range or note says why and is not saved (REQ-AIC-102)', async ({
    page,
  }) => {
    await open(page);
    const { title, row, lowest, highest, note, button, unsaved } = storyOf(
      page,
      'ts_bridge',
    );
    await title.click();
    const asked = asksOf(page);
    const alert = row.getByRole('alert');
    await lowest.fill('80');
    await expect(alert).toHaveText(
      'The lowest rating can’t be above the highest. Change one of them.',
    );
    await expect(
      row.getByRole('img', { name: 'No range to show' }),
    ).toBeVisible();
    await highest.focus();
    await button('Save').click();
    await expect(lowest).toBeFocused();
    for (const wrong of ['', '101', '4.5', '-1', 'ten']) {
      await lowest.fill(wrong);
      await expect(alert).toHaveText(
        'Give both as whole numbers from 0 to 100.',
      );
    }
    await lowest.fill('40');
    await expect(alert).toHaveCount(0);

    await note.fill('   ');
    await expect(alert).toHaveText(
      'Write a note: why do we expect this range?',
    );
    await button('Save').click();
    await expect(note).toBeFocused();
    await note.fill('x'.repeat(501));
    await expect(alert).toHaveText(
      'Keep the note to 500 characters or fewer. It has 501.',
    );
    await button('Save').click();
    await expect(unsaved.first()).toBeVisible();
    expect(asked).toEqual([]);
    await note.fill('x'.repeat(500));
    await button('Save').click();
    await expect(row.getByText('Saved', { exact: true })).toBeVisible();
  });

  test('what is typed stays on its closed row, marked, until it is cancelled (REQ-AIC-101)', async ({
    page,
  }) => {
    await open(page);
    const lantern = storyOf(page, 'ts_lantern');
    const kettle = storyOf(page, 'ts_kettle');
    await lantern.title.click();
    await lantern.highest.fill('95');
    await kettle.title.click();
    await expect(kettle.words).toBeVisible();
    await expect(lantern.unsaved).toHaveCount(1);
    await expect(kettle.unsaved).toHaveCount(0);
    await expect(lantern.range).toHaveText('75 to 90');

    await lantern.title.click();
    await expect(lantern.highest).toHaveValue('95');
    // Leaving asks first.
    const asked = page.waitForEvent('dialog');
    await page.evaluate(() => void setTimeout(() => location.reload()));
    const dialog = await asked;
    expect(dialog.type()).toBe('beforeunload');
    await dialog.dismiss();

    await lantern.button('Cancel').click();
    await expect(lantern.title).toBeFocused();
    await expect(lantern.title).toHaveAttribute('aria-expanded', 'false');
    await expect(lantern.unsaved).toHaveCount(0);
    await lantern.title.click();
    await expect(lantern.highest).toHaveValue('90');
  });

  test('when someone else saved first, the page asks to reload, shows their change and keeps what was typed (REQ-AIC-073, REQ-AIC-104)', async ({
    page,
  }) => {
    await open(page, 'moderator-ai-raced');
    const story = storyOf(page, 'ts_kettle');
    await story.title.click();
    await story.lowest.fill('10');
    await story.note.fill('My own nonsense.');
    await story.button('Save').click();
    const stale = story.row.locator('[data-dataset-stale]');
    await expect(stale).toContainText(
      'Someone else changed this story. Reload to see their change.',
    );
    await expect(story.note).toHaveValue('My own nonsense.');
    await expect(story.button('Save')).toBeDisabled();

    // A reload that fails loses nothing either.
    const path = `**${ROUTE}/ts_kettle`;
    await page.route(path, (r) => r.abort());
    await story.button('Reload').click();
    await expect(stale).toContainText('We couldn’t reach He Is Real');
    await expect(story.note).toHaveValue('My own nonsense.');
    await page.unroute(path);

    await story.button('Reload').click();
    await expect(stale).toHaveCount(0);
    await expect(story.range).toHaveText('5 to 55');
    await expect(story.noteSaved).toHaveText('Note: Nonsense by another.');
    await expect(story.last).toContainText('other-moderator@heisreal.today');
    // The highest wasn't typed, so it is theirs; the lowest and the note were.
    await expect(story.lowest).toHaveValue('10');
    await expect(story.highest).toHaveValue('55');
    await expect(story.note).toHaveValue('My own nonsense.');
    await expect(story.status).toHaveText(
      'Not saved You have changed the range and the note. The row above shows what is saved now.',
    );
    await expect(story.status).toBeFocused();
    const asked = asksOf(page);
    await story.button('Save').click();
    await expect(story.status).toContainText('Saved');
    expect(asked[0]).toBe(
      'PATCH /ts_kettle {"expected":{"min":10},"expectedNote":"My own nonsense."}',
    );
    await expect(story.range).toHaveText('10 to 55');
    await expect(story.noteSaved).toHaveText('Note: My own nonsense.');
  });

  test('a save that fails says why and keeps what was typed; pressing Save again saves it (REQ-AIC-101)', async ({
    page,
  }) => {
    await open(page);
    const story = storyOf(page, 'ts_bridge');
    await story.title.click();
    await story.lowest.fill('40');
    const path = `**${ROUTE}/ts_bridge`;
    await page.route(path, (r) => r.abort());
    await story.button('Save').click();
    await expect(story.row.getByRole('alert')).toContainText(
      'We couldn’t reach He Is Real',
    );
    await expect(story.lowest).toHaveValue('40');
    await page.unroute(path);
    await story.button('Save').click();
    await expect(story.status).toContainText('Saved');
    await expect(story.row.getByRole('alert')).toHaveCount(0);
  });

  test('the list or a story that can’t be loaded says why and can be tried again; no stories says so (REQ-AIC-098, REQ-AIC-100)', async ({
    page,
  }) => {
    await useSession(page, 'moderator-ai');
    await page.route(`**${ROUTE}`, (r) => r.abort());
    await page.goto(PAGE);
    const main = page.getByRole('main');
    await expect(main.getByRole('alert')).toContainText(
      'We couldn’t reach He Is Real',
    );
    await page.unroute(`**${ROUTE}`);
    await main.getByRole('button', { name: 'Try again' }).click();
    await expect(rows(page)).toHaveCount(6);

    const story = storyOf(page, 'ts_lantern');
    await page.route(`**${ROUTE}/*`, (r) => r.abort());
    await story.title.click();
    await expect(story.row.getByRole('alert')).toBeVisible();
    await page.unroute(`**${ROUTE}/*`);
    await story.button('Try again').click();
    await expect(story.words).toBeVisible();

    const other = await page.context().newPage();
    await useSession(other, 'moderator-ai-empty');
    await other.goto(PAGE);
    await expect(
      other.getByText('There are no test stories here yet.'),
    ).toBeVisible();
  });

  test('the AI’s ratings of a training set story are under a cover, and only taking it off asks for them (REQ-AIC-103, REQ-AIC-107)', async ({
    page,
  }) => {
    await open(page);
    const asked = asksOf(page);
    const story = storyOf(page, 'ts_lantern');
    const { cover, ratings } = story;
    await story.title.click();
    await expect(cover).toContainText(
      /^The AI ratings are hidden, apply your judgement first\./,
    );
    const show = story.button('Show the AI ratings');
    await expect(show).toHaveAttribute('aria-expanded', 'false');
    await expect(ratings).toHaveCount(0);
    expect(asked).toEqual(['GET /ts_lantern']);

    await show.click();
    const hide = story.button('Hide the AI ratings');
    await expect(hide).toHaveAttribute('aria-expanded', 'true');
    await expect(hide).toBeFocused();
    await expect(cover).not.toContainText('hidden');
    await expect(ratings).toHaveText([
      /^28 Dec 2026, 09:30 · Version 2\s*AI gave 88\s*As expected$/,
      /^27 Dec 2026, 09:30 · Version 2\s*The rating couldn’t be made\.$/,
      /^26 Dec 2026, 09:30 · Version 1\s*The rating couldn’t be made: that month’s budget was spent\.$/,
      /^25 Dec 2026, 09:30 · Version 1\s*AI gave 60\s*Marked down$/,
    ]);
    // The story too, in case someone else saved it since.
    expect([...asked].sort()).toEqual([
      'GET /ts_lantern',
      'GET /ts_lantern',
      'GET /ts_lantern/ratings',
    ]);
    await expect(story.row.locator('[data-dataset-stale]')).toHaveCount(0);

    // A renewed session leaves the cover off, and asks for nothing again.
    await page.evaluate(() =>
      window.dispatchEvent(new Event('e2e-renew-session')),
    );
    await expect(page.locator('html')).toHaveAttribute(
      'data-e2e-renewals',
      '1',
    );
    await expect(ratings).toHaveCount(4);
    expect(asked).toHaveLength(3);

    // Judged by the range as it is saved, not as it is typed.
    await story.lowest.fill('60');
    await expect(ratings.last()).toContainText('Marked down');
    await story.button('Save').click();
    await expect(story.status).toContainText('Saved');
    await expect(cover).toContainText('judged by the saved range, 60 to 90.');
    await expect(ratings.last()).toContainText('As expected');

    await hide.click();
    await expect(ratings).toHaveCount(0);
    await expect(cover).toContainText('The AI ratings are hidden');
  });

  test('a miss has the words a test result has for it (REQ-AIC-107)', async ({
    page,
  }) => {
    await open(page);
    const story = storyOf(page, 'ts_kettle');
    await story.title.click();
    await story.button('Show the AI ratings').click();
    await expect(story.ratings).toHaveText([
      /AI gave 24\s*As expected$/,
      /AI gave 75\s*Passed by mistake$/,
      /AI gave 26\s*Out of expected range$/,
    ]);
  });

  test('the cover is back each time a story is opened (REQ-AIC-107)', async ({
    page,
  }) => {
    await open(page);
    const lantern = storyOf(page, 'ts_lantern');
    const kettle = storyOf(page, 'ts_kettle');
    await lantern.title.click();
    await lantern.button('Show the AI ratings').click();
    await expect(lantern.ratings).toHaveCount(4);
    const asked = asksOf(page);
    await kettle.title.click();
    await expect(kettle.button('Show the AI ratings')).toBeVisible();
    await lantern.title.click();
    await expect(lantern.button('Show the AI ratings')).toBeVisible();
    await expect(lantern.ratings).toHaveCount(0);
    expect(asked).toEqual(['GET /ts_kettle']);
  });

  test('the ratings are judged by a range someone else saved since the story was read, and what is typed stays (REQ-AIC-107, REQ-AIC-104)', async ({
    page,
    request,
  }) => {
    await open(page);
    const story = storyOf(page, 'ts_lantern');
    const read = page.waitForRequest(
      (r) => r.url().endsWith('/ts_lantern') && r.method() === 'GET',
    );
    await story.title.click();
    const sent = await read;
    await expect(story.words).toBeVisible();
    await story.note.fill('My own nonsense.');
    await story.title.click();
    const saved = await request.patch(sent.url(), {
      headers: {
        authorization: (await sent.allHeaders())['authorization'],
        'content-type': 'application/merge-patch+json',
        'if-match': '"1"',
      },
      data: '{"expected":{"min":60}}',
    });
    expect(saved.status()).toBe(200);

    await story.title.click();
    await story.button('Show the AI ratings').click();
    await expect(story.ratings.last()).toContainText('As expected');
    await expect(story.cover).toContainText(
      'judged by the saved range, 60 to 90.',
    );
    const stale = story.row.locator('[data-dataset-stale]');
    await expect(stale).toContainText('Someone else changed this story.');
    await expect(story.note).toHaveValue('My own nonsense.');
    await expect(story.lowest).toHaveValue('75');
    await expect(story.button('Save')).toBeDisabled();
    await story.button('Reload').click();
    await expect(stale).toHaveCount(0);
    await expect(story.lowest).toHaveValue('60');
    await expect(story.note).toHaveValue('My own nonsense.');
    await expect(story.ratings.last()).toContainText('As expected');
  });

  test('a validation set story’s cover can’t be taken off, and its ratings are never asked for (REQ-AIC-008, REQ-AIC-103)', async ({
    page,
  }) => {
    await open(page, 'admin-ai');
    const asked = asksOf(page);
    const story = storyOf(page, 'ts_kept_spoon');
    await story.title.click();
    await expect(story.cover).toHaveText(
      'Rating on validation set is never shown to prevent over fitting AI parameters',
    );
    await expect(story.cover.getByRole('button')).toHaveCount(0);
    await expect(story.button('Show the AI ratings')).toHaveCount(0);
    await story.lowest.fill('80');
    await story.button('Save').click();
    await expect(story.status).toContainText('Saved');
    expect(asked.filter((a) => a.includes('ratings'))).toEqual([]);
  });

  test('no ratings yet says so, and ratings that can’t be loaded say why and can be tried again (REQ-AIC-107)', async ({
    page,
  }) => {
    await open(page);
    const story = storyOf(page, 'ts_bridge');
    await story.title.click();
    const path = `**${ROUTE}/ts_bridge/ratings`;
    await page.route(path, (r) => r.abort());
    await story.button('Show the AI ratings').click();
    await expect(story.cover.getByRole('alert')).toContainText(
      'We couldn’t reach He Is Real',
    );
    await page.unroute(path);
    let answer: () => void = () => undefined;
    const held = new Promise<void>((go) => (answer = go));
    await page.route(path, async (r) => {
      await held;
      await r.continue();
    });
    await story.button('Try again').click();
    const says = story.cover.getByRole('status');
    await expect(says).toHaveText('Loading the AI ratings…');
    await expect(story.button('Hide the AI ratings')).toBeFocused();
    answer();
    await expect(says).toHaveText(
      'No saved version of the AI check has rated this story yet.',
    );
    await expect(story.ratings).toHaveCount(0);
  });

  test('the AI check page’s results say how many test stories were changed since the test ran, and use their ranges (REQ-AIC-074)', async ({
    page,
  }) => {
    await open(page, 'moderator-ai');
    const results = page.locator('[data-tests-results]');
    const line = results.locator('[data-tests-ranges]');
    const visit = (path: string) => page.goto(`${WEB_SIGNED_IN_URL}${path}`);
    await visit('/admin/ai-check');
    await expect(results).toBeVisible();
    await expect(line).toHaveCount(0);

    for (const [id, says] of [
      ['ts_kettle', '1 test story was'],
      // Kept back: the working stories' test says nothing of it.
      ['ts_kept_spoon', '1 test story was'],
      ['ts_bridge', '2 test stories were'],
    ]) {
      await visit('/admin/ai-test-dataset');
      const story = storyOf(page, id);
      await story.title.click();
      await story.highest.fill('99');
      await story.button('Save').click();
      await expect(story.status).toContainText('Saved');
      await visit('/admin/ai-check');
      await expect(line).toHaveText(
        `Judged by today’s ranges. ${says} changed since this test ran.`,
      );
    }
    await results.getByRole('tab', { name: /^All/ }).click();
    await expect(page.locator('[data-test-story="ts_kettle"]')).toContainText(
      'Expected 0 to 99',
    );
  });
});
