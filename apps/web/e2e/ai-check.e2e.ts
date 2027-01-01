import { randomUUID } from 'node:crypto';
import { expect, type Page, test } from './policy-watch';
import { Contract } from '@heisreal/contracts/testing';
import { BEHAVIOUR_DEVICES } from './devices';
import { expectAllTargets, expectNoHorizontalOverflow } from './helpers';
import { fixtureToken, STUB_USER_URL, WEB_SIGNED_IN_URL } from './servers';

// The AI check on the moderators' pages: the list's "AI check" column and its sort, and the card
// between a story and the decision on it. The stub api-admin (stub-ai-check.mjs) has a waiting story
// in each state for a session whose name has `ai-check`; for every other session it is off. The
// pages fit every device; the behaviour runs on one phone and one desktop.

const fresh = (name = 'moderator-ai-check') => `${name}-${randomUUID()}`;
async function useSession(page: Page, session: string) {
  await page.addInitScript(
    (s) => window.localStorage.setItem('e2e-session', s),
    session,
  );
}
const open = (page: Page, id: string) =>
  page.goto(`${WEB_SIGNED_IN_URL}/moderation/${id}`);
const card = (page: Page) => page.getByRole('region', { name: 'AI check' });
const areas = (page: Page) =>
  card(page).getByRole('list', { name: 'Rating per area' });
const again = (page: Page) =>
  card(page).getByRole('button', { name: /^Check/ });
const guidance = (page: Page) => page.locator('[data-ai-guidance]');
/** Stops the page's clock: time then passes only as a test says. */
const freeze = async (page: Page) =>
  page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
/** As if the moderator went to another tab, or came back. */
const setVisible = (page: Page, state: 'hidden' | 'visible') =>
  page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value,
    });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
const inList = (page: Page, id: string) =>
  page.locator(`[data-list-item="${id}"] [data-list-ai-check]`);

test('the AI check fits the list and the review page, with 44 px targets (REQ-AIC-064, REQ-AIC-066)', async ({
  page,
}) => {
  await useSession(page, fresh());
  await page.goto(`${WEB_SIGNED_IN_URL}/moderation?sort=rating`);
  await expect(page.locator('[data-list-item]')).toHaveCount(20);
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);

  for (const id of ['mod_video', 'mod_written', 'mod_long_title']) {
    await open(page, id);
    await expect(card(page)).toBeVisible();
    await expectNoHorizontalOverflow(page);
  }
  await open(page, 'mod_video');
  await card(page).getByText('See all 3 runs').click();
  // The rows and the runs are in the story's article, which expectAllTargets leaves out.
  for (const target of [
    ...(await areas(page).getByRole('button').all()),
    ...(await card(page).locator('fieldset label').all()),
    again(page),
  ]) {
    expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(43.5);
  }
  await areas(page).getByRole('button').first().click();
  await expect(guidance(page)).toBeInViewport({ ratio: 1 });
  await expectNoHorizontalOverflow(page);
});

test.describe('the AI check', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop',
    );
  });

  test('the list shows each story’s rating or why it has none, and sorts waiting stories by lowest rating, unrated last (REQ-AIC-032, REQ-AIC-033, REQ-AIC-034, REQ-AIC-064)', async ({
    page,
  }) => {
    await useSession(page, fresh());
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation`);
    for (const [id, words, tone] of [
      ['mod_video', '35%', 'danger'],
      ['mod_wait_10', '85%', 'success'],
      ['mod_written', 'Queued for AI check', 'neutral'],
      ['mod_processing', 'Missing transcript', 'danger'],
      ['mod_long_title', 'Couldn’t be made', 'danger'],
      ['mod_wait_05', 'Paused this month', 'neutral'],
      ['mod_wait_09', 'AI check is off', 'neutral'],
    ]) {
      const badge = inList(page, id).locator('[data-slot=status-badge]');
      await expect(badge).toHaveText(words);
      await expect(badge).toHaveAttribute('data-tone', tone);
    }

    const toggle = page.locator('[data-filters-toggle]');
    if (await toggle.isVisible()) await toggle.click();
    await page.getByText('Lowest rating first').click();
    await expect(page).toHaveURL(/[?&]sort=rating/);
    await expect(page.locator('[data-list-ai-check]').first()).toContainText(
      '0%',
    );
    await page.getByRole('button', { name: 'Show more' }).click();
    await expect(page.locator('[data-list-item]')).toHaveCount(25);
    const ratings = (
      await page
        .locator('[data-list-ai-check] [data-slot=status-badge]')
        .allTextContents()
    ).map((t) => (t.endsWith('%') ? Number.parseInt(t) : 101));
    expect(ratings).toEqual([...ratings].sort((a, b) => a - b));
    expect(ratings.at(-1)).toBe(101);

    // Another tab doesn't offer that order, so it opens in the default one, from a typed address too.
    await page
      .getByRole('navigation', { name: 'Story states' })
      .getByRole('link', { name: /^Rejected/ })
      .click();
    await expect(page).toHaveURL(/\/moderation\?state=rejected$/);
    await expect(page.locator('[data-list-item]')).toHaveCount(1);
    await page.goto(
      `${WEB_SIGNED_IN_URL}/moderation?state=rejected&sort=rating`,
    );
    await expect(page.locator('[data-list-item]')).toHaveCount(1);
    await expect(page.getByText('Lowest rating first')).toHaveCount(0);
  });

  test('the card shows the main rating and a bar per area, and swaps to an earlier run (REQ-AIC-065, REQ-AIC-067)', async ({
    page,
  }) => {
    await useSession(page, fresh());
    await open(page, 'mod_video');
    await expect(card(page)).toContainText(
      'Showing run 3 · 4 Nov 2026, 10:14 · configuration v5',
    );
    await expect(card(page).getByText('Main rating: 35%')).toBeVisible();
    await expect(areas(page).getByRole('button')).toHaveCount(3);
    await expect(
      areas(page).getByRole('button', { name: 'Area three 35 out of 100' }),
    ).toBeVisible();
    // Each bar is filled as far as its area's score.
    const filled = await areas(page)
      .getByRole('button')
      .evaluateAll((rows) =>
        rows.map((row) => {
          const bar = row.querySelector('[data-slot=rating-bar]');
          const width = (e?: Element | null) =>
            e?.getBoundingClientRect().width ?? 0;
          return Math.round((100 * width(bar?.firstElementChild)) / width(bar));
        }),
      );
    expect(filled).toEqual([100, 60, 35]);
    // Between the story and the decision on it.
    const order = await page
      .locator('[data-ai-check], [data-decisions]')
      .evaluateAll((all) =>
        all.map((e) => Object.keys((e as HTMLElement).dataset)[0]),
      );
    expect(order.filter((k) => k !== 'slot')).toEqual(['aiCheck', 'decisions']);

    await card(page).getByText('See all 3 runs').click();
    const runs = card(page).getByRole('group', { name: 'Run shown' });
    await expect(runs.getByRole('radio', { name: /^Run 3 / })).toBeChecked();
    await expect(runs.getByRole('radio')).toHaveCount(3);
    await runs.getByText('Run 1 ·').click();
    await expect(card(page)).toContainText('Showing run 1');
    await expect(card(page).getByText('Main rating: 100%')).toBeVisible();
    await expect(
      areas(page).getByRole('button', { name: 'Area three 100 out of 100' }),
    ).toHaveAccessibleDescription(/^Configuration v4 asked: Blue three lamps/);
  });

  test('pointing at an area, tabbing to it or tapping it shows what the AI was asked; Escape closes it (REQ-AIC-066)', async ({
    page,
  }, info) => {
    await useSession(page, fresh());
    await open(page, 'mod_video');
    const rows = areas(page).getByRole('button');
    if (info.project.name.startsWith('phone')) {
      await rows.nth(2).tap();
      await expect(guidance(page)).toContainText('Blue three lamps');
      await card(page).getByRole('heading').tap();
      await expect(guidance(page)).toHaveCount(0);
    } else {
      // Anywhere on the row: on its score.
      await rows.nth(2).getByText('35').hover();
      await expect(guidance(page)).toContainText('Configuration v5 asked:');
      await expect(guidance(page)).toContainText('Blue three lamps');
      // It stays while the pointer is in it.
      await guidance(page).hover();
      await expect(guidance(page)).toBeVisible();
      await page.mouse.move(0, 0);
      await expect(guidance(page)).toHaveCount(0);
    }
    await rows.first().focus();
    // With its panel closed, Tab goes to the next row (an open panel's guidance comes first).
    await page.keyboard.press('Escape');
    await page.keyboard.press('Tab');
    await expect(rows.nth(1)).toBeFocused();
    await expect(guidance(page)).toHaveCount(1);
    await expect(guidance(page)).toContainText('Blue two');
    if (!info.project.name.startsWith('phone')) {
      // The pointer passing over another row leaves the focused one's panel to come back.
      await rows.nth(2).hover();
      await expect(guidance(page)).toContainText('Blue three lamps');
      await page.mouse.move(0, 0);
      await expect(guidance(page)).toContainText('Blue two');
    }
    await page.keyboard.press('Escape');
    await expect(guidance(page)).toHaveCount(0);
    await expect(rows.nth(1)).toBeFocused();
    if (!info.project.name.startsWith('phone')) {
      // With the focus on one row and the pointer on another, Escape leaves neither's panel open.
      await page.keyboard.press('Tab');
      await expect(guidance(page)).toContainText('Blue three lamps');
      await rows.first().hover();
      await expect(guidance(page)).toContainText('Blue one lamps');
      await page.keyboard.press('Escape');
      await expect(guidance(page)).toHaveCount(0);
      await page.mouse.move(0, 0);
      await expect(rows.nth(2)).toBeFocused();
      await expect(guidance(page)).toHaveCount(0);
    }
  });

  test('at 320 px, guidance much longer than the screen can all be read with the keyboard alone, and Escape goes back to its row (REQ-AIC-066)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await useSession(page, fresh());
    await page.route('**/v1/moderation/stories/mod_video', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      for (const area of body.aiCheck.runs[0].areas)
        area.guidance = `Firstword ${'purple kettles hum beside tall ladders '.repeat(220)}lastword`;
      return route.fulfill({ response, json: body });
    });
    await open(page, 'mod_video');
    const rows = areas(page).getByRole('button');
    await expect(rows).toHaveCount(3);
    const words = page.getByRole('region', { name: /^Guidance for Area/ });
    /** Whether a word of the panel is on the screen, with nothing over it. */
    const shows = (word: string) =>
      guidance(page).evaluate((panel, word) => {
        const texts = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
        while (texts.nextNode()) {
          const at = texts.currentNode.textContent?.indexOf(word) ?? -1;
          if (at < 0) continue;
          const range = document.createRange();
          range.setStart(texts.currentNode, at);
          range.setEnd(texts.currentNode, at + word.length);
          const { left, right, top, bottom } = range.getBoundingClientRect();
          return [
            [left, top],
            [right - 1, bottom - 1],
          ].every(([x, y]) => panel.contains(document.elementFromPoint(x, y)));
        }
        return false;
      }, word);
    const press = (key: string, word: string) =>
      expect(async () => {
        await page.keyboard.press(key);
        expect(await shows(word)).toBe(true);
      }).toPass({ intervals: [100] });
    await rows.first().focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    for (const [i, name] of [
      'Guidance for Area one',
      'Guidance for Area two with a longer name than most',
      'Guidance for Area three',
    ].entries()) {
      await expect(rows.nth(i)).toBeFocused();
      await expect(guidance(page)).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Tab');
      await expect(words).toBeFocused();
      await expect(words).toHaveAccessibleName(name);
      await press('End', 'lastword');
      await press('Home', 'Firstword');
      await expect(guidance(page)).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Shift+Tab');
      await expect(rows.nth(i)).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(words).toBeFocused();
      if (i < 2) await page.keyboard.press('Tab');
    }
    await page.keyboard.press('Escape');
    await expect(guidance(page)).toHaveCount(0);
    await expect(rows.nth(2)).toBeFocused();
  });

  test('pointing at another area while one’s guidance has the focus doesn’t lose the focus (REQ-AIC-066)', async ({
    page,
  }, info) => {
    test.skip(info.project.name.startsWith('phone'), 'no pointer that hovers');
    await useSession(page, fresh());
    await open(page, 'mod_video');
    const rows = areas(page).getByRole('button');
    await rows.nth(2).hover();
    await guidance(page).getByText('Blue three lamps').click();
    const words = page.getByRole('region', { name: 'Guidance for Area three' });
    await expect(words).toBeFocused();
    // It stays open for the focus once the pointer has left.
    await page.mouse.move(0, 0);
    await expect(words).toBeFocused();
    await rows.first().hover();
    await expect(guidance(page)).toContainText('Blue one lamps');
    await expect(rows.nth(2)).toBeFocused();
  });

  test('“Check again with AI” asks once and shows the new run without leaving the page, while the decision stays open (REQ-AIC-035, REQ-AIC-036, REQ-AIC-068)', async ({
    page,
  }) => {
    await page.clock.install();
    await useSession(page, fresh());
    await open(page, 'mod_video');
    let asks = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/ai-check')) asks++;
    });
    await page.getByRole('button', { name: 'Send back' }).click();
    const note = page.getByLabel('Your note to the person');
    await note.fill('Could you say');
    await again(page).click();
    await expect(again(page)).toBeDisabled();
    await expect(again(page)).toHaveText('Checking again…');
    await expect(card(page).getByRole('status')).toContainText(
      'This page refreshes itself.',
    );
    for (let i = 0; i < 2; i++) {
      const read = page.waitForResponse('**/v1/moderation/stories/mod_video');
      await page.clock.runFor(5_000);
      await (await read).finished();
    }
    await expect(card(page)).toContainText('Showing run 4');
    await expect(card(page).getByText('Main rating: 78%')).toBeVisible();
    await expect(card(page).getByRole('status')).toHaveText(
      'The new rating is in: 78%.',
    );
    await expect(again(page)).toBeEnabled();
    await expect(card(page).getByText('See all 4 runs')).toBeVisible();
    expect(asks).toBe(1);
    await expect(note).toHaveValue('Could you say');
    await expect(
      page.locator('[data-decisions]').getByRole('button').first(),
    ).toBeEnabled();
  });

  test('a card that waits looks every few seconds, runs no timer while the page is hidden, and stops after 10 minutes (REQ-AIC-068, REQ-AIC-069)', async ({
    page,
  }) => {
    await page.clock.install();
    await useSession(page, fresh());
    await open(page, 'mod_video');
    await expect(again(page)).toBeEnabled();
    await freeze(page);
    // The page's timers from here on that haven't fired or been cleared. An API call's own 30-second
    // limit isn't one: it ends by itself.
    await page.evaluate(() => {
      const live = new Set<number>();
      const { setTimeout: start, clearTimeout: clear } = window;
      Object.assign(window, {
        liveTimers: live,
        setTimeout: (run: () => void, ms?: number) => {
          const id = start(() => {
            live.delete(id);
            run();
          }, ms);
          if (ms !== 30_000) live.add(id);
          return id;
        },
        clearTimeout: (id: number) => {
          live.delete(id);
          clear(id);
        },
      });
    });
    const timers = () =>
      page.evaluate(
        () =>
          (window as unknown as { liveTimers: Set<number> }).liveTimers.size,
      );
    let reads = 0;
    // The asked-for rating never comes.
    await page.route('**/v1/moderation/stories/mod_video', async (route) => {
      reads++;
      const response = await route.fetch();
      const body = await response.json();
      body.aiCheck.runs = body.aiCheck.runs.slice(-3);
      return route.fulfill({ response, json: body });
    });
    await again(page).click();
    // It waits for its next look.
    await expect.poll(timers).toBeGreaterThan(0);
    await page.clock.runFor(5_000);
    await expect.poll(() => reads).toBe(1);
    await expect.poll(timers).toBeGreaterThan(0);

    await setVisible(page, 'hidden');
    expect(await timers()).toBe(0);
    await page.clock.runFor(60_000);
    expect(reads).toBe(1);
    expect(await timers()).toBe(0);

    // Back in view: it goes on looking, and the 10 minutes were counted meanwhile.
    const back = page.waitForResponse('**/v1/moderation/stories/mod_video');
    await setVisible(page, 'visible');
    // Answered before the time goes on: a look made while a read is on its way waits for that one.
    await (await back).finished();
    expect(reads).toBe(2);
    await expect.poll(timers).toBeGreaterThan(0);
    await page.clock.runFor(5_000);
    await expect.poll(() => reads).toBe(3);
    await setVisible(page, 'hidden');
    await page.clock.runFor(10 * 60_000);
    await expect(again(page)).toBeDisabled();
    await setVisible(page, 'visible');
    await page.clock.runFor(1);
    await expect(card(page).getByRole('status')).toHaveText(
      'No rating has come back after 10 minutes. You can check again.',
    );
    await expect(again(page)).toBeEnabled();
  });

  test('a slow read doesn’t move the end of the 10 minutes (REQ-AIC-068, REQ-AIC-069)', async ({
    page,
  }) => {
    await page.clock.install();
    await useSession(page, fresh());
    await open(page, 'mod_video');
    await expect(again(page)).toBeEnabled();
    await freeze(page);
    let reads = 0;
    // No read is ever answered.
    await page.route('**/v1/moderation/stories/mod_video', () => {
      reads++;
    });
    const now = () => page.evaluate(() => Date.now());
    const asked = await now();
    await again(page).click();
    await expect(async () => {
      await page.clock.runFor(1_000);
      expect(reads).toBe(1);
    }).toPass();
    await page.clock.fastForward(asked + 599_000 - (await now()));
    await expect(again(page)).toBeDisabled();
    // The 10 minutes began once the press was answered, by when the clock may have gone on a little.
    // A read gives up after 30 seconds: the end comes well before one more would.
    await expect(async () => {
      await page.clock.runFor(1_000);
      expect(await card(page).getByRole('status').textContent()).toBe(
        'No rating has come back after 10 minutes. You can check again.',
      );
    }).toPass();
    expect((await now()) - asked).toBeLessThan(620_000);
    await expect(again(page)).toBeEnabled();
  });

  for (const last of ['stalls', 'fails'] as const)
    test(`a story still queued after 10 minutes says “Couldn’t be made” and can be checked again, when the last read ${last}; a later answer replaces that (REQ-AIC-033, REQ-AIC-068, REQ-AIC-069)`, async ({
      page,
    }) => {
      await page.clock.install();
      await useSession(page, fresh());
      await open(page, 'mod_written');
      await expect(card(page)).toContainText('Queued for AI check');
      await freeze(page);
      const opened = await page.evaluate(() => Date.now());
      // From the first look on.
      let asked = 0;
      let rated = false;
      await page.route(
        '**/v1/moderation/stories/mod_written',
        async (route) => {
          asked++;
          if (!rated) return last === 'fails' ? route.abort() : undefined;
          const response = await route.fetch();
          const body = await response.json();
          const from = await page.request.get(
            `${STUB_USER_URL}/v1/moderation/stories/mod_video`,
            { headers: route.request().headers() },
          );
          body.aiCheck = (await from.json()).aiCheck;
          return route.fulfill({ response, json: body });
        },
      );
      await expect(async () => {
        await page.clock.runFor(1_000);
        expect(asked).toBeGreaterThan(0);
      }).toPass();
      // The wait began before the clock stopped, a moment after the page opened.
      const now = await page.evaluate(() => Date.now());
      await page.clock.fastForward(opened + 540_000 - now);
      await expect(card(page)).toContainText('Queued for AI check');
      await expect(again(page)).toHaveCount(0);
      await page.clock.runFor(60_000);
      await expect(card(page).locator('[data-slot=status-badge]')).toHaveText(
        'Couldn’t be made',
      );
      await expect(card(page)).toContainText(
        'No rating came back from the AI check.',
      );
      await expect(again(page)).toBeEnabled();

      // The page's own refresh, once a minute.
      rated = true;
      await page.clock.runFor(60_000);
      await expect(card(page).getByText('Main rating: 35%')).toBeVisible();
      await expect(card(page)).not.toContainText('Couldn’t be made');
    });

  for (const first of ['the card', 'the page'] as const)
    test(`one read at a time: the page shown again while ${first}’s read has no answer yet asks for no other (REQ-AIC-069)`, async ({
      page,
    }) => {
      await page.clock.install();
      await useSession(page, fresh());
      await open(page, 'mod_written');
      await expect(card(page)).toContainText('Queued for AI check');
      await freeze(page);
      // Each read waits until the test lets it go.
      const held: (() => void)[] = [];
      let reads = 0;
      await page.route(
        '**/v1/moderation/stories/mod_written',
        async (route) => {
          reads++;
          await new Promise<void>((go) => held.push(go));
          return route.continue();
        },
      );
      /** Lets time pass, until every read it starts is counted: a later request has been answered. */
      const pass = async (ms: number) => {
        await page.clock.runFor(ms);
        await page.evaluate(() => fetch('/health').then((r) => r.text()));
      };
      const release = async () => {
        const answer = page.waitForResponse('**/stories/mod_written');
        held.shift()?.();
        await (await answer).finished();
      };
      if (first === 'the card')
        await expect(async () => {
          await pass(1_000);
          expect(reads).toBe(1);
        }).toPass();
      await setVisible(page, 'hidden');
      await setVisible(page, 'visible');
      await expect.poll(() => reads).toBe(1);
      // Longer than the card waits between two looks.
      await pass(12_000);
      expect(reads).toBe(1);
      await release();
      // The next is the card's, and again the only one: nothing else was waiting to be answered.
      await expect(async () => {
        await page.clock.runFor(1_000);
        expect(reads).toBe(2);
      }).toPass();
      await pass(12_000);
      expect(reads).toBe(2);
      expect(held).toHaveLength(1);
    });

  test('a queued story’s rating shows by itself once it is made (REQ-AIC-069)', async ({
    page,
  }) => {
    await page.clock.install();
    await useSession(page, fresh());
    await open(page, 'mod_written');
    await expect(card(page)).toContainText('Queued for AI check');
    await expect(again(page)).toHaveCount(0);
    await page.route('**/v1/moderation/stories/mod_written', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.aiCheck = {
        state: 'rated',
        resumesOn: null,
        runs: [
          {
            id: 'r',
            at: '2026-11-04T10:00:00.000Z',
            configId: 'c',
            configVersion: 5,
            main: 60,
            error: null,
            areas: [{ key: 'a', title: 'Area one', guidance: 'G', score: 60 }],
          },
        ],
      };
      return route.fulfill({ response, json: body });
    });
    await page.clock.runFor(5_000);
    await expect(card(page).getByText('Main rating: 60%')).toBeVisible();
    // Its only run is the one shown.
    await expect(card(page).locator('[data-ai-runs]')).toHaveCount(0);
  });

  test('a story with no rating says why, and offers a check only where one can be made; its decision is open whatever the state (REQ-AIC-033, REQ-AIC-036, REQ-AIC-070)', async ({
    page,
  }) => {
    await useSession(page, fresh());
    for (const [id, badge, why, button] of [
      ['mod_written', 'Queued for AI check', 'The words are there', false],
      [
        'mod_processing',
        'Missing transcript',
        'An Admin approves this story.',
        false,
      ],
      [
        'mod_transcribing',
        'Waiting for transcript',
        'is still being made. The AI check starts once it is stored.',
        false,
      ],
      [
        'mod_long_title',
        'Couldn’t be made',
        'was tried 3 times, last on 4 Nov 2026, 08:30, and failed each time.',
        true,
      ],
      [
        'mod_wait_07',
        'Couldn’t be made',
        'No rating came back from the AI check.',
        true,
      ],
      [
        'mod_wait_05',
        'Paused this month',
        'Ratings start again on 1 December.',
        false,
      ],
      [
        'mod_wait_09',
        'AI check is off',
        'Stories aren’t sent to the AI at the moment.',
        false,
      ],
    ] as const) {
      await open(page, id);
      await expect(card(page).locator('[data-slot=status-badge]')).toHaveText(
        badge,
      );
      await expect(card(page)).toContainText(why);
      await expect(again(page)).toHaveCount(button ? 1 : 0);
      for (const name of ['Approve', 'Send back', 'Reject'])
        await expect(
          page.locator('[data-decisions]').getByRole('button', { name }),
        ).toBeEnabled();
    }
    // Sent again: the rating from before is there to look at, but isn't the story's.
    await open(page, 'mod_wait_08');
    await expect(card(page)).toContainText('Queued for AI check');
    await expect(areas(page)).toHaveCount(0);
    await card(page).getByText('See the earlier run').click();
    await card(page).getByText('Run 1 ·').click();
    await expect(card(page).getByText('Main rating: 80%')).toBeVisible();
    await expect(card(page)).toContainText('Queued for AI check');
    // Never sent to the AI, and not waiting: nothing to say.
    await open(page, 'mod_published');
    await expect(page.locator('[data-decisions]')).toBeVisible();
    await expect(card(page)).toHaveCount(0);
  });

  test('while submitted stories aren’t sent to the AI, a rated story keeps its rating and no check is offered (REQ-AIC-033, REQ-AIC-071)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-ai-check-off'));
    let read = page.waitForResponse('**/v1/admin/ai-check');
    await open(page, 'mod_video');
    // Test stories are sent: only the answer for submitted ones may count here.
    expect(await (await read).json()).toEqual({
      ratesSubmittedStories: false,
      ratesTestStories: true,
    });
    await expect(card(page).getByText('Main rating: 35%')).toBeVisible();
    await expect(card(page).getByText('See all 3 runs')).toBeVisible();
    await expect(again(page)).toHaveCount(0);

    read = page.waitForResponse('**/v1/admin/ai-check');
    await open(page, 'mod_wait_09');
    await (await read).finished();
    const badge = card(page).locator('[data-slot=status-badge]');
    await expect(badge).toHaveText('AI check is off');
    await expect(badge).toHaveAttribute('data-tone', 'neutral');
    await expect(again(page)).toHaveCount(0);
  });

  for (const { name, session, story, press, shows } of [
    { name: 'queued', story: 'mod_written', shows: 'Queued for AI check' },
    { name: 'failed', story: 'mod_long_title', shows: 'Couldn’t be made' },
    {
      name: 'being checked again',
      story: 'mod_video',
      press: true,
      shows: 'Checking again…',
    },
    {
      name: 'refused another check',
      session: 'moderator-ai-check-off',
      story: 'mod_video',
      press: true,
      shows: 'The AI check is off.',
    },
  ])
    test(`a decision is accepted while the story’s AI check is ${name} (REQ-AIC-036)`, async ({
      page,
    }) => {
      await page.clock.install();
      await useSession(page, fresh(session));
      // Only a page that couldn't read that the check is off offers what is then refused.
      if (session) await page.route('**/v1/admin/ai-check', (r) => r.abort());
      await open(page, story);
      await expect(card(page)).toBeVisible();
      // The card stays as it is: its time doesn't pass.
      await freeze(page);
      if (press) await again(page).click();
      await expect(card(page)).toContainText(shows);
      await page
        .locator('[data-decisions]')
        .getByRole('button', { name: 'Approve' })
        .click();
      await expect(page.locator('[data-review-notice]')).toHaveText(
        'Approved. It’s on the site now.',
      );
      await expect(page.locator('[data-review-status]')).toHaveText(
        'Published',
      );
    });

  test('what goes wrong in the card stays in it: refused, no connection, an api-admin older than the page (REQ-AIC-036, REQ-AIC-068, REQ-AIC-071)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-ai-check-off'));
    // The page couldn't read that the check is off.
    await page.route('**/v1/admin/ai-check', (route) => route.abort());
    await open(page, 'mod_video');
    const problem = card(page).getByRole('alert');
    await again(page).click();
    await expect(problem).toHaveText('The AI check is off.');
    for (const [code, detail] of [
      ['no_configuration', 'Nothing is saved yet.'],
      ['transcript_not_ready', 'The transcript is still being made.'],
      ['transcript_unavailable', 'There are no words to check.'],
    ]) {
      await page.route('**/ai-check', (route) =>
        route.request().method() === 'POST'
          ? route.fulfill({
              status: 409,
              contentType: 'application/problem+json',
              headers: { 'access-control-allow-origin': WEB_SIGNED_IN_URL },
              json: {
                type: 'about:blank',
                title: 'Conflict',
                status: 409,
                code,
                detail,
              },
            })
          : route.continue(),
      );
      await again(page).click();
      await expect(problem).toHaveText(detail);
      await expect(again(page)).toBeEnabled();
    }
    await page.route('**/ai-check', (route) => route.abort());
    await again(page).click();
    await expect(problem).toContainText('We couldn’t reach He Is Real');
    await expect(card(page).getByText('Main rating: 35%')).toBeVisible();
    await expect(
      page.locator('[data-decisions]').getByRole('button', { name: 'Approve' }),
    ).toBeEnabled();

    await page.route('**/v1/moderation/stories/mod_video', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      delete body.aiCheck;
      return route.fulfill({ response, json: body });
    });
    await open(page, 'mod_video');
    await expect(page.locator('[data-decisions]')).toBeVisible();
    await expect(card(page)).toHaveCount(0);
  });
});

test('the stub’s AI check answers fit the contract', async ({
  request,
}, info) => {
  test.skip(info.project.name !== 'desktop-1280', 'one device');
  const contract = new Contract('api-admin.yaml');
  const call = async (
    method: 'GET' | 'POST',
    path: string,
    session: string,
  ) => {
    const res = await request.fetch(`${STUB_USER_URL}${path}`, {
      method,
      headers: { authorization: `Bearer ${fixtureToken(session)}` },
    });
    const body = await res.json();
    expect(
      contract.problems({
        method,
        path: new URL(res.url()).pathname,
        status: res.status(),
        contentType: res.headers()['content-type'] ?? null,
        body,
      }),
      path,
    ).toEqual([]);
    return { status: res.status(), body };
  };
  const mine = fresh();
  const stories = '/v1/moderation/stories';
  const { body } = await call('GET', `${stories}?sort=rating&limit=50`, mine);
  for (const { id } of body.data) await call('GET', `${stories}/${id}`, mine);
  const check = (id: string, session = mine) =>
    call('POST', `${stories}/${id}/ai-check`, session);
  expect((await check('mod_video')).status).toBe(202);
  expect((await check('no_such')).status).toBe(404);
  expect((await check('mod_video', 'user-x')).status).toBe(403);
  expect((await check('mod_video', fresh('moderator-off'))).status).toBe(409);
  expect(
    (await call('GET', `${stories}?state=rejected&sort=rating`, mine)).status,
  ).toBe(400);
});
