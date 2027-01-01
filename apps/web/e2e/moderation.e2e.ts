import { randomUUID } from 'node:crypto';
import { expect, type Locator, type Page, test } from './policy-watch';
import { Contract } from '@heisreal/contracts/testing';
import { BEHAVIOUR_DEVICES } from './devices';
import {
  accountButton,
  chooseOption,
  expectAllTargets,
  expectChosen,
  expectNoHorizontalOverflow,
  optionLabels,
  withReference,
  failWith,
  expectWholeWords,
} from './helpers';
import { sentReference, shownReference } from './no-answer';
import { fixtureToken, STUB_USER_URL, WEB_SIGNED_IN_URL } from './servers';

const DAY = 24 * 3600 * 1000;

// The moderators' pages (M3 plan PRs 1 and 6): /moderation lists
// every story that isn't public, one state at a time as tabs with counts (opening on waiting for
// review, oldest sent first; drafts never sent for Admins only), narrowed by a title search,
// formats and themes in a side panel (folded into "Filters and sort" on phones) and sorted, all
// in the address; and /moderation/{id} shows one as the public would see it (the story page's
// own parts, with the player's speed menu), what the moderator can do with it, and its history
// with moderators' notes. Approve, Send back and Reject a waiting story (a note for the last two),
// Take down a published one and Show it again; refusals in plain words; the first decision
// wins; only an Admin approves anyway, never in the upload-link hour; a
// rejected story can be approved, sent back or put back in the waiting list, and any
// taken-down one shown again, sent back or rejected; only an Admin deletes, after one
// question.
// Moderators and up only; the admin menu shows Moderation to them. The pages fit every device;
// the behaviour runs on one phone and one desktop. The stub api-admin (stub-api-user.mjs) serves
// fixed stories and keeps each session's decisions; a published story's public page offers its
// Take down to moderators only; sessions starting `moderator` are
// Moderators, `admin` Admins.

async function useSession(page: Page, session: string) {
  await page.addInitScript(
    (s) => window.localStorage.setItem('e2e-session', s),
    session,
  );
}

/** A session of its own (the stub keeps each session's decisions): `prefix` sets the role. */
const fresh = (prefix: string) => `${prefix}-${randomUUID()}`;

const listItems = (page: Page) => page.locator('[data-list-item]');
const titles = (page: Page) => page.locator('[data-list-title]');
const tabs = (page: Page) =>
  page.getByRole('navigation', { name: 'Story states' }).getByRole('link');
const tab = (page: Page, name: string) =>
  page
    .getByRole('navigation', { name: 'Story states' })
    .getByRole('link', { name: new RegExp(`^${name}`) });
/** A box or radio in the side panel, by its line (the input hides behind its drawn mark). */
const option = (panel: Locator, name: string) =>
  panel.locator('label').filter({ hasText: name });
/** The side panel; on phones it opens from "Filters and sort (N)" first. */
async function filters(page: Page) {
  await expect(page.locator('[data-filters]')).toBeAttached();
  const toggle = page.locator('[data-filters-toggle]');
  if (
    (await toggle.isVisible()) &&
    (await toggle.getAttribute('aria-expanded')) === 'false'
  )
    await toggle.click();
  return page.getByRole('region', { name: 'Filters and sort' });
}

test('/moderation and a story under review fit, with 44 px targets (REQ-MOD-043, REQ-MOD-188)', async ({
  page,
}) => {
  await useSession(page, 'moderator-fit');
  await page.goto(`${WEB_SIGNED_IN_URL}/moderation`);
  await expect(listItems(page)).toHaveCount(20);
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
  // A long theme wraps inside its own cell, clear of the waiting time beside it.
  const long = page.locator('[data-list-item="mod_long_title"]');
  const chip = long.locator('[data-list-themes] li');
  await expect(chip).toHaveText('Recovery from addiction and alcoholism');
  const [c, cell, time] = await Promise.all(
    [
      chip,
      long.locator('[data-list-themes]'),
      long.locator('[data-list-waiting]'),
    ].map(async (l) => {
      const b = await l.boundingBox();
      if (!b) throw new Error('not rendered');
      return b;
    }),
  );
  expect(c.x + c.width).toBeLessThanOrEqual(cell.x + cell.width + 0.5);
  const apart =
    c.x + c.width <= time.x + 0.5 ||
    time.x + time.width <= c.x + 0.5 ||
    c.y + c.height <= time.y + 0.5 ||
    time.y + time.height <= c.y + 0.5;
  expect(apart, 'the theme overlaps the waiting time').toBe(true);
  // No column wider than 1200 px, on the widest screens too (Joel, 2026-11-17).
  const column = await page.locator('[data-list-column]').boundingBox();
  expect(column?.width ?? 0).toBeLessThanOrEqual(1200);
  // The side panel open, with every theme shown, and an Admin's tabs.
  const panel = await filters(page);
  await expect(panel.getByRole('heading', { name: 'Themes' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'More themes' }).click();
  await expect(
    panel.getByRole('link', { name: 'Doubt', exact: true }),
  ).toBeAttached();
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
  await page.goto(`${WEB_SIGNED_IN_URL}/moderation?state=hidden`);
  await expect(listItems(page)).toHaveCount(2);
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
  // Nothing matches: the message offers Clear filters.
  await page.goto(`${WEB_SIGNED_IN_URL}/moderation?q=nothing+like+it`);
  await expect(page.locator('[data-list-empty]')).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
  for (const id of [
    'mod_video',
    'mod_written',
    'mod_long_title',
    'mod_taken_down',
    'mod_cooldown',
    'mod_encoding',
  ]) {
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/${id}`);
    await expect(page.locator('[data-history-entry]').first()).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expectAllTargets(page);
  }
  // With the note form open.
  await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_written`);
  await page.getByRole('button', { name: 'Send back' }).click();
  await expect(page.getByLabel('Your note to the person')).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
  // All: cards of every state, each with its badge.
  await page.goto(`${WEB_SIGNED_IN_URL}/moderation?state=all&sort=newest`);
  await expect(listItems(page)).toHaveCount(20);
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
  // An Admin's list (seven tabs), and their view of a story: the sender's email and address, with
  // a Block confirm open.
  await useSession(page, fresh('admin-fit'));
  await page.goto(`${WEB_SIGNED_IN_URL}/moderation`);
  await expect(tabs(page)).toHaveCount(7);
  await expect(listItems(page)).toHaveCount(20);
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
  await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_video`);
  await page
    .locator('[data-sender-email]')
    .getByRole('button', { name: 'Block' })
    .click();
  await expect(page.locator('[data-sender-email]')).toContainText(
    'It stays until an Admin removes it.',
  );
  // And the social media consent's words open.
  await page.getByText('Read what they agreed to (version 0)').click();
  await expect(
    page.locator('[data-review-sharing] [data-legal-text]'),
  ).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
});

test.describe('moderation', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop',
    );
  });

  test('a moderator opens the list on waiting stories, oldest first, and reads a story with its history (REQ-MOD-018, REQ-MOD-028, REQ-MOD-045, REQ-MOD-047)', async ({
    page,
  }) => {
    await useSession(page, 'moderator-reads');
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation`);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Moderation' }),
    ).toBeVisible();
    // A moderator's menu has these four: the other staff pages are for admins.
    const menu = page.getByRole('navigation', { name: 'Admin pages' });
    await expect(menu.getByRole('link')).toHaveText([
      'Moderation',
      'AI check',
      'AI Test Dataset',
      'Staff',
    ]);

    await expect(tab(page, 'Waiting for review')).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(listItems(page)).toHaveCount(20);
    const first = listItems(page).first();
    await expect(first.locator('[data-list-title]')).toHaveText(
      'The night I stopped running',
    );
    await expect(first).toContainText('Video:');
    await expect(first.locator('[data-list-themes]')).toHaveText('Healing');
    await page.getByRole('button', { name: 'Show more' }).click();
    await expect(listItems(page)).toHaveCount(25);
    await expect(listItems(page).last()).toContainText(
      'Two moderators at once',
    );
    await expect(page.getByRole('button', { name: 'Show more' })).toHaveCount(
      0,
    );

    // A written story sent back once with a note, then sent again.
    await page
      .locator('[data-list-item="mod_written"]')
      .getByRole('link')
      .click();
    await expect(page).toHaveURL(/\/moderation\/mod_written$/);
    await expect(
      page.getByRole('heading', {
        level: 1,
        name: 'A habit that became a faith',
      }),
    ).toBeVisible();
    await expect(page.locator('[data-review-status]')).toHaveText(
      'Waiting for review',
    );
    await expect(page.getByRole('main')).toContainText(
      'Sent for review 1 November 2026 at 10:05 by Anonymous',
    );
    await expect(page.getByRole('list', { name: 'Themes' })).toContainText(
      'Doubt',
    );
    await expect(
      page.getByRole('img', { name: 'A photo shared with this story' }),
    ).toBeVisible();
    const history = page.locator('[data-history-entry]');
    await expect(history).toHaveCount(3);
    await expect(history.nth(1)).toContainText(
      'Sent back by e2e-moderator@heisreal.today',
    );
    await expect(history.nth(1)).toContainText(
      'Thank you for sharing this. Could you say a little more about what changed that winter?',
    );
    await expect(history.nth(2)).toContainText('Sent again by the person');

    // A video plays in Bunny's player with its speed menu on.
    await page.getByRole('link', { name: 'Back to the list' }).click();
    await page
      .locator('[data-list-item="mod_video"]')
      .getByRole('link')
      .click();
    const player = page.locator('[data-player] iframe');
    await expect(player).toHaveAttribute('src', /[?&]showSpeed=true(&|$)/);
    await expect(player).toHaveAttribute('src', /[?&]autoplay=false(&|$)/);
  });

  const decisions = (page: Page) => page.locator('[data-decisions]');
  const notice = (page: Page) => page.locator('[data-review-notice]');

  test('approve publishes it; the page then offers to take it down (REQ-MOD-066)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-approves'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_video`);
    await decisions(page).getByRole('button', { name: 'Approve' }).click();
    await expect(notice(page)).toHaveText('Approved. It’s on the site now.');
    await expect(notice(page)).toBeFocused();
    await expect(page.locator('[data-review-status]')).toHaveText('Published');
    await expect(
      decisions(page).getByRole('button', { name: 'Take down' }),
    ).toBeVisible();
    await expect(page.locator('[data-history-entry]').last()).toContainText(
      'Approved by e2e-moderator@heisreal.today',
    );
  });

  test('send back and reject need a note, which the person will read (REQ-MOD-056)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-sends-back'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_written`);
    await decisions(page).getByRole('button', { name: 'Send back' }).click();
    const note = page.getByLabel('Your note to the person');
    await expect(note).toBeFocused();
    const send = decisions(page).getByRole('button', { name: 'Send back' });
    await expect(send).toBeDisabled();
    await note.fill('   ');
    await expect(send).toBeDisabled();
    await note.fill('Thank you. Could you say who helped you that winter?');
    await expect(decisions(page)).toContainText('52 / 2,000 characters');
    await send.click();
    await expect(notice(page)).toHaveText(
      'Sent back. The person can read your note.',
    );
    // Still open to moderators, with nothing to decide.
    await expect(page.locator('[data-review-status]')).toHaveText(
      'Sent back by a moderator',
    );
    await expect(decisions(page)).toHaveCount(0);

    // Cancel closes the note without deciding.
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_long_title`);
    await decisions(page).getByRole('button', { name: 'Reject' }).click();
    await decisions(page).getByRole('button', { name: 'Cancel' }).click();
    await decisions(page).getByRole('button', { name: 'Reject' }).click();
    await page
      .getByLabel('Your note to the person')
      .fill('Thank you for sharing this with us.');
    await decisions(page).getByRole('button', { name: 'Reject' }).click();
    await expect(notice(page)).toHaveText(
      'Rejected. The person can read your note.',
    );
  });

  test('an emoji counts as one character in the note, as the server counts it: 2,000 fit and are sent (REQ-MOD-056)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-emoji'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_written`);
    await decisions(page).getByRole('button', { name: 'Send back' }).click();
    const note = page.getByLabel('Your note to the person');
    await note.fill('🙏'.repeat(2001));
    await expect(note).toHaveValue('🙏'.repeat(2000));
    await expect(decisions(page)).toContainText('2,000 / 2,000 characters');
    // Full: typing in the middle adds nothing and takes nothing out.
    await note.evaluate((el: HTMLTextAreaElement) =>
      el.setSelectionRange(1000, 1000),
    );
    await page.keyboard.type('X');
    await expect(note).toHaveValue('🙏'.repeat(2000));
    await decisions(page).getByRole('button', { name: 'Send back' }).click();
    await expect(notice(page)).toHaveText(
      'Sent back. The person can read your note.',
    );
  });

  test('the first decision wins (D-1): the second moderator is told and the page refreshes (REQ-MOD-062, REQ-MOD-064)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-second'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_raced`);
    await decisions(page).getByRole('button', { name: 'Approve' }).click();
    await expect(notice(page)).toHaveText(
      'Another moderator has already decided this story.',
    );
    await expect(page.locator('[data-review-status]')).toHaveText('Rejected');
    // Now it's the rejection's buttons, not the waiting story's.
    await expect(page.locator('[data-decisions] button')).toHaveText([
      'Approve',
      'Send back',
      'Put back in the waiting list',
    ]);
  });

  test('approval waits for the media, in plain words; only an Admin approves anyway, the upload link still live too (REQ-SAV-005, REQ-MOD-065, REQ-MOD-088, REQ-MOD-090, REQ-MOD-091, REQ-MOD-092)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-waits'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_processing`);
    await decisions(page).getByRole('button', { name: 'Approve' }).click();
    const refused = page.locator('[data-decision-refused]');
    await expect(refused).toHaveText(
      'The audio file is still being processed. Try again in a few minutes.',
    );
    await expect(
      page.getByRole('button', { name: 'Approve anyway' }),
    ).toHaveCount(0);

    // An Admin may approve anyway while it is still processing…
    await useSession(page, fresh('admin-approves-anyway'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_processing`);
    await decisions(page).getByRole('button', { name: 'Approve' }).click();
    await page.getByRole('button', { name: 'Approve anyway' }).click();
    await expect(notice(page)).toHaveText('Approved. It’s on the site now.');

    // While the upload link could still replace the file, a Moderator is told when they can
    // approve it. The stub's deadline is 1 November at 14:05:59: not today, so the message names
    // the day too, and the time rounded up to the minute (moderation-api.spec.ts has the one for
    // today).
    await useSession(page, fresh('moderator-cooldown'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_cooldown`);
    await decisions(page).getByRole('button', { name: 'Approve' }).click();
    await expect(refused).toHaveText(
      'The video is still being processed. You can approve it from 1 November 2026 at 14:06.',
    );
    await expect(
      page.getByRole('button', { name: 'Approve anyway' }),
    ).toHaveCount(0);

    // An Admin is told the same, and that the file could still be replaced until then, and may
    // approve anyway (MA4 D).
    await useSession(page, fresh('admin-cooldown'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_cooldown`);
    await decisions(page).getByRole('button', { name: 'Approve' }).click();
    await expect(refused.locator('p')).toHaveText([
      'The video is still being processed. You can approve it from 1 November 2026 at 14:06.',
      'The video could still be replaced until 1 November 2026 at 14:06.',
    ]);
    await page.getByRole('button', { name: 'Approve anyway' }).click();
    await expect(notice(page)).toHaveText('Approved. It’s on the site now.');
  });

  for (const { session, approve, show } of [
    {
      session: 'transcript-wait',
      approve:
        'The transcript is still being made. Try again in a few minutes.',
      show: 'The transcript is still being made. Try again in a few minutes.',
    },
    {
      session: 'no-transcript',
      approve:
        'The transcript couldn’t be made, so only an Admin can approve it.',
      show: 'The transcript couldn’t be made, so only an Admin can show it again.',
    },
  ])
    test(`a Moderator can’t approve or show again without the transcript, an Admin can: ${session} (REQ-TRN-015, REQ-TRN-025, REQ-MOD-091, REQ-MOD-092, REQ-MOD-093)`, async ({
      page,
    }) => {
      const refused = page.locator('[data-decision-refused]');
      const press = async (story: string, name: string) => {
        await page.goto(`${WEB_SIGNED_IN_URL}/moderation/${story}`);
        await decisions(page).getByRole('button', { name }).click();
      };
      await useSession(page, fresh(`moderator-${session}`));
      await press('mod_video', 'Approve');
      await expect(refused).toHaveText(approve);
      await press('mod_taken_down', 'Show again');
      await expect(refused).toHaveText(show);

      await useSession(page, fresh(`admin-${session}`));
      await press('mod_video', 'Approve');
      await expect(refused).toContainText(approve);
      await page.getByRole('button', { name: 'Approve anyway' }).click();
      await expect(notice(page)).toHaveText('Approved. It’s on the site now.');
      await press('mod_taken_down', 'Show again');
      await expect(refused).toContainText(show);
      await page.getByRole('button', { name: 'Show anyway' }).click();
      await expect(notice(page)).toHaveText(
        'Shown again. It’s back on the site.',
      );
    });

  test('take down a published story with a reason, and show it again (G5) (REQ-MOD-057)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-takes-down'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_published`);
    await expect(page.locator('[data-review-status]')).toHaveText('Published');
    await decisions(page).getByRole('button', { name: 'Take down' }).click();
    await page
      .getByLabel('Why it’s being taken down')
      .fill('A family member asked us to check it first.');
    await decisions(page).getByRole('button', { name: 'Take down' }).click();
    await expect(notice(page)).toHaveText(
      'Taken down. It stays off the site until a moderator shows it again.',
    );
    await expect(page.locator('[data-review-status]')).toHaveText(
      'Taken down by a moderator',
    );
    const last = page.locator('[data-history-entry]').last();
    await expect(last).toContainText(
      'Taken down by e2e-moderator@heisreal.today',
    );
    await expect(last).toContainText(
      'Why it was taken downA family member asked us to check it first.',
    );
    await decisions(page).getByRole('button', { name: 'Show again' }).click();
    await expect(notice(page)).toHaveText(
      'Shown again. It’s back on the site.',
    );
    await expect(page.locator('[data-review-status]')).toHaveText('Published');
  });

  test('an audio file still being processed says so, with no player (REQ-MOD-051)', async ({
    page,
  }) => {
    await useSession(page, 'moderator-processing');
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_processing`);
    await expect(page.locator('[data-media-note="processing"]')).toHaveText(
      'This audio file is still being processed. Reload the page in a few minutes to watch it.',
    );
    await expect(page.locator('[data-player]')).toHaveCount(0);
  });

  // Part 1a (Joel, 2026-11-10, 2026-11-14): what moderators see of a file our side
  // couldn't check, and of one that couldn't be used.
  test('the list says when a story has a problem on our side', async ({
    page,
  }) => {
    await useSession(page, 'moderator-ours');
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation`);
    const problems = page.locator('[data-list-problem]');
    await expect(problems).toHaveCount(1);
    await expect(
      page.locator('[data-list-item="mod_processing"] [data-list-problem]'),
    ).toHaveText('Can’t be reviewed yet: a problem on our side');
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation?state=hidden`);
    await expect(
      page.locator('[data-list-item="mod_hidden_by_site"] [data-list-problem]'),
    ).toHaveText('A problem on our side');
    await expect(
      page.locator('[data-list-item="mod_taken_down"] [data-list-problem]'),
    ).toHaveCount(0);
  });

  // TC22 B (Joel, 2026-12-29): a transcript that couldn't be made shows on the list; "a problem
  // on our side" stays as it was.
  test('the list says when a waiting story’s transcript couldn’t be made (REQ-MOD-160)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-no-transcript'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation`);
    const mark = page.locator(
      '[data-list-item="mod_video"] [data-list-problem]',
    );
    await expect(mark).toHaveText(
      'The transcript couldn’t be made: only an Admin can approve',
    );
    await expect(mark).toBeVisible();
    await expect(
      page.locator('[data-list-item="mod_written"] [data-list-problem]'),
    ).toHaveCount(0);
    await expect(
      page.locator('[data-list-item="mod_processing"] [data-list-problem]'),
    ).toHaveText('Can’t be reviewed yet: a problem on our side');
    await expectNoHorizontalOverflow(page);
  });

  test('a story sent back for its length or size says so in its history, for a video and a recording (REQ-MOD-163, REQ-MOD-182)', async ({
    page,
  }) => {
    await useSession(page, 'moderator-left');
    for (const [format, what, reason, is] of [
      ['video', 'video', 'too_long', 'longer'],
      ['audio', 'recording', 'too_long', 'longer'],
      ['video', 'video', 'too_big', 'bigger'],
      ['audio', 'recording', 'too_big', 'bigger'],
    ]) {
      await page.route('**/v1/moderation/stories/mod_video', async (route) => {
        const response = await route.fetch({
          headers: { ...route.request().headers(), 'if-none-match': '' },
        });
        const body = await response.json();
        body.primaryFormat = format;
        body.statusLog[1].unusableReason = reason;
        return route.fulfill({ response, json: body });
      });
      await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_video`);
      const entry = page.locator('[data-history-entry="fileUnusable"] strong');
      await expect(entry).toHaveText(
        `Sent back automatically: the ${what} is ${is} than we can take`,
      );
    }
  });

  test('a story sent back automatically shows it in its history, and an open page says when it changes (REQ-MOD-052, REQ-MOD-053, REQ-MOD-054)', async ({
    page,
  }) => {
    await useSession(page, 'moderator-left');
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_video`);
    const history = page.locator('[data-history-entry]');
    await expect(history).toHaveCount(3);
    await expect(history.nth(1)).toContainText(
      'Sent back automatically: the video couldn’t be processed',
    );
    await expect(history.nth(1)).not.toContainText('by ');
    await expect(page.locator('[data-review-status]')).toHaveText(
      'Waiting for review',
    );
    // A note being written when the story changes underneath.
    const NOTE = 'Please say a little more about how you came to faith.';
    const note = page.locator('[data-decisions] textarea');
    await page
      .locator('[data-decisions]')
      .getByRole('button', { name: 'Send back' })
      .click();
    await note.fill(NOTE);
    // Sent back while open: the page checks again when the tab is back in view.
    await page.route('**/v1/moderation/stories/mod_video', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch({
        headers: { ...route.request().headers(), 'if-none-match': '' },
      });
      const body = await response.json();
      body.version += 1;
      body.status = 'editing';
      return route.fulfill({ response, json: body });
    });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    // It says so and waits: the page stays as it was, the note stays, the decisions are off.
    const stale = page.locator('[data-review-stale]');
    await expect(stale).toContainText(
      'This story changed while you had it open.',
    );
    await expect(page.locator('[data-review-status]')).toHaveText(
      'Waiting for review',
    );
    await expect(note).toHaveValue(NOTE);
    const decisions = page.locator('[data-decisions] button');
    await expect(decisions).toHaveCount(2);
    for (const button of await decisions.all())
      await expect(button).toBeDisabled();
    // Reload shows it as it is now.
    await stale.getByRole('button', { name: 'Reload to see it' }).click();
    await expect(stale).toHaveCount(0);
    await expect(page.locator('[data-review-status]')).not.toHaveText(
      'Waiting for review',
    );
  });

  test('an Admin’s open delete step waits once the story changes underneath', async ({
    page,
  }) => {
    await useSession(page, fresh('admin-stale-delete'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_video`);
    await decisions(page).getByRole('button', { name: 'Delete' }).click();
    const confirm = page.locator('[data-confirm-delete]');
    await expect(
      confirm.getByRole('button', { name: 'Delete story' }),
    ).toBeEnabled();
    // Sent back while open: the page checks again when the tab is back in view.
    await page.route('**/v1/moderation/stories/mod_video', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch({
        headers: { ...route.request().headers(), 'if-none-match': '' },
      });
      const body = await response.json();
      body.version += 1;
      body.status = 'editing';
      return route.fulfill({ response, json: body });
    });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.locator('[data-review-stale]')).toContainText(
      'This story changed while you had it open.',
    );
    // It can't delete what the Admin hasn't seen; "Keep it" still closes the step.
    await expect(
      confirm.getByRole('button', { name: 'Delete story' }),
    ).toBeDisabled();
    await confirm.getByRole('button', { name: 'Keep it' }).click();
    await expect(confirm).toHaveCount(0);
    await expect(
      decisions(page).getByRole('button', { name: 'Delete' }),
    ).toBeDisabled();
  });

  test('a story that’s gone says so', async ({ page }) => {
    await useSession(page, 'moderator-gone');
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/no_such_story`);
    await expect(page.locator('[data-review-gone]')).toContainText(
      'This story isn’t here any more.',
    );
  });

  // Every story that isn't public, by state; drafts for Admins only. The
  // states are tabs with counts, links in the address (Back works).
  test('a moderator moves between the states’ tabs, each with its count (REQ-MOD-025, REQ-MOD-026, REQ-MOD-027, REQ-MOD-071)', async ({
    page,
  }) => {
    await useSession(page, 'moderator-states');
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation`);
    // Counts whatever the filters; no drafts for a moderator.
    await expect(tabs(page)).toHaveText([
      'Waiting for review(25)',
      'Processing / cooldown(3)',
      'Being edited(2)',
      'Taken down(2)',
      'Rejected(1)',
      'All(33)',
    ]);
    await tab(page, 'Being edited').click();
    await expect(page).toHaveURL(/\/moderation\?state=editing$/);
    await expect(tab(page, 'Being edited')).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(titles(page)).toHaveText([
      'Waiting for a word',
      'Changing a line',
    ]);
    // Off the Waiting for review tab the time column is "In this state".
    await expect(page.getByRole('main')).not.toContainText('Waiting:');
    await tab(page, 'Taken down').click();
    await expect(titles(page)).toHaveText([
      'A video that stopped playing',
      'The letter I never sent',
    ]);
    await page.goBack();
    await expect(page).toHaveURL(/state=editing$/);
    await expect(titles(page)).toHaveText([
      'Waiting for a word',
      'Changing a line',
    ]);
    await tab(page, 'Rejected').click();
    await expect(titles(page)).toHaveText(['Not for this site']);
    // A rejected story opens with its history, and its rejection can be overturned.
    await listItems(page).first().getByRole('link').click();
    await expect(page.locator('[data-review-status]')).toHaveText('Rejected');
    await expect(page.locator('[data-decisions] button')).toHaveText([
      'Approve',
      'Send back',
      'Put back in the waiting list',
    ]);
    await expect(page.locator('[data-history-entry]')).toHaveCount(2);

    // Drafts never sent aren't a moderator's, even by address.
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation?state=draft`);
    await expect(tab(page, 'Waiting for review')).toHaveAttribute(
      'aria-current',
      'page',
    );
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_draft`);
    await expect(page.locator('[data-review-gone]')).toBeVisible();
  });

  // Joel, 2026-11-17: search, sort, formats (any) and themes (all) in the side
  // panel, every one of them in the address.
  test('a moderator searches, sorts and filters by format and theme, and clears the filters (REQ-MOD-029, REQ-MOD-031, REQ-MOD-036)', async ({
    page,
  }) => {
    await useSession(page, 'moderator-filters');
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation`);
    let panel = await filters(page);
    // One format at a time, as browse, with each one's count within the tab.
    const format = (p: Locator) => p.getByLabel('Format', { exact: true });
    expect(await optionLabels(format(panel))).toEqual([
      'All formats',
      'Video (1)',
      'Audio (1)',
      'Written (23)',
    ]);
    await chooseOption(format(panel), 'Audio (1)');
    await expect(page).toHaveURL(/\/moderation\?format=audio$/);
    await expect(titles(page)).toHaveText(['Singing again']);
    panel = await filters(page);
    await chooseOption(format(panel), 'Video (1)');
    await expect(page).toHaveURL(/\/moderation\?format=video$/);
    await expect(titles(page)).toHaveText(['The night I stopped running']);
    // Clear filters: the whole list again.
    panel = await filters(page);
    await panel.getByRole('link', { name: 'Clear filters' }).click();
    await expect(page).toHaveURL(/\/moderation$/);
    await expect(listItems(page)).toHaveCount(20);

    // Themes stack, as browse (Joel 2026-11-21), with browse's own picker: the folded ones
    // open in place, each turns on and off on its own, and a story must carry every chosen one.
    const theme = (p: Locator, name: string) =>
      p.getByRole('link', { name, exact: true });
    panel = await filters(page);
    await panel.getByRole('button', { name: 'More themes' }).click();
    await theme(panel, 'Doubt').click();
    await expect(page).toHaveURL(/\?theme=doubt$/);
    await expect(titles(page)).toHaveText(['A habit that became a faith']);
    panel = await filters(page);
    await theme(panel, 'Healing').click();
    await expect(page).toHaveURL(/\?theme=doubt&theme=healing$/);
    for (const name of ['Doubt', 'Healing'])
      await expect(theme(panel, name)).toHaveAttribute('aria-current', 'true');
    // No story here is about both.
    await expect(page.locator('[data-list-empty]')).toContainText(
      'No stories match these filters.',
    );
    panel = await filters(page);
    await theme(panel, 'Doubt').click();
    await expect(page).toHaveURL(/\?theme=healing$/);
    await expect(titles(page)).toContainText(['The night I stopped running']);
    panel = await filters(page);
    await panel.getByRole('link', { name: 'Clear themes' }).click();
    await expect(page).toHaveURL(/\/moderation$/);
    await expect(listItems(page)).toHaveCount(20);
    // At most 10, as browse (Joel 2026-11-21): an 11th stays unchosen, with a note.
    const ten = [
      'answered_prayers',
      'doubt',
      'faith',
      'forgiveness',
      'grief',
      'joy',
      'peace',
      'salvation',
      'waiting',
      'healing',
    ].sort();
    await page.goto(
      `${WEB_SIGNED_IN_URL}/moderation?${ten.map((id) => `theme=${id}`).join('&')}`,
    );
    panel = await filters(page);
    await theme(panel, 'Hope').click();
    await expect(
      panel.getByRole('status').filter({
        hasText: 'You can choose up to 10 themes.',
      }),
    ).toBeVisible();
    await expect(theme(panel, 'Hope')).not.toHaveAttribute('aria-current');
    await expect(page).not.toHaveURL(/theme=hope/);
    // The format and theme together: both must match.
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation?format=audio&theme=doubt`);
    await expect(page.locator('[data-list-empty]')).toContainText(
      'No stories match these filters.',
    );
    await page
      .locator('[data-list-empty]')
      .getByRole('link', { name: 'Clear filters' })
      .click();
    await expect(listItems(page)).toHaveCount(20);

    // A title search, ignoring capitals; with the sort, all in the address.
    panel = await filters(page);
    await panel.getByLabel('Search titles').fill('WAITING STORY 1');
    await panel.getByRole('button', { name: 'Search' }).click();
    await expect(page).toHaveURL(/\?q=WAITING\+STORY\+1$/);
    await expect(titles(page)).toHaveText(
      Array.from({ length: 10 }, (_, i) => `Waiting story ${i + 10}`),
    );
    panel = await filters(page);
    await option(panel, 'Newest first').click();
    await expect(page).toHaveURL(/q=WAITING\+STORY\+1&sort=newest$/);
    await expect(titles(page).first()).toHaveText('Waiting story 19');
    // The address alone opens the same list (a shared link, a reload).
    await page.reload();
    panel = await filters(page);
    await expect(panel.getByLabel('Search titles')).toHaveValue(
      'WAITING STORY 1',
    );
    await expect(
      panel.getByRole('radio', { name: 'Newest first' }),
    ).toBeChecked();
    await expect(titles(page).first()).toHaveText('Waiting story 19');
    // An emoji counts as one character, as the server counts it: 100 fit and are searched for.
    const search = panel.getByLabel('Search titles');
    await search.fill('🙏'.repeat(101));
    await expect(search).toHaveValue('🙏'.repeat(100));
    await search.press('Enter');
    await expect
      .poll(() => new URL(page.url()).searchParams.get('q'))
      .toBe('🙏'.repeat(100));
    // Recently changed: the stories changed since they were sent come first.
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation?sort=changed`);
    await expect(titles(page).nth(0)).toHaveText(
      'Averyveryverylongwordthatkeepsgoingwithoutanyspacesatalltoseethatitwraps',
    );
    await expect(titles(page).nth(1)).toHaveText('A habit that became a faith');
    // Filters stay as the tab changes.
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation?theme=doubt`);
    await tab(page, 'Being edited').click();
    await expect(page).toHaveURL(/state=editing&theme=doubt$/);
    await expect(titles(page)).toHaveText(['Waiting for a word']);
  });

  // Codex round 1: two quick choices both count, even before the first has reached the address.
  test('a format and a theme chosen quickly, before the page has caught up, both count (REQ-MOD-035)', async ({
    page,
  }) => {
    await useSession(page, 'moderator-quick');
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation`);
    await expect(listItems(page)).toHaveCount(20);
    // Hold the page's own navigations (Next's RSC requests) until both are chosen.
    const held: (() => Promise<void>)[] = [];
    const navigation = (url: URL) =>
      url.pathname === '/moderation' && url.searchParams.has('_rsc');
    await page.route(navigation, (route) => {
      held.push(() => route.continue().catch(() => undefined));
    });
    const panel = await filters(page);
    const format = panel.getByLabel('Format', { exact: true });
    const healing = panel.getByRole('link', { name: 'Healing', exact: true });
    await chooseOption(format, 'Video (1)');
    await expectChosen(format, 'Video (1)');
    await healing.click();
    await expect(healing).toHaveAttribute('aria-current', 'true');
    await expectChosen(format, 'Video (1)');
    await expect.poll(() => held.length).toBeGreaterThan(0);
    await page.unroute(navigation);
    await Promise.all(held.map((go) => go()));
    await expect(page).toHaveURL(/\/moderation\?format=video&theme=healing$/);
    await expect(titles(page)).toHaveText(['The night I stopped running']);
    // Back: the choices follow the address again.
    await page.goBack();
    await expect(page).not.toHaveURL(/theme=healing/);
    const back = await filters(page);
    await expect(
      back.getByRole('link', { name: 'Healing', exact: true }),
    ).not.toHaveAttribute('aria-current', 'true');

    // Codex round 2: Clear filters, pressed before a choice has reached the address, drops it
    // too, even though it leads back to the address the page is already on.
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation`);
    await expect(listItems(page)).toHaveCount(20);
    held.length = 0;
    await page.route(navigation, (route) => {
      held.push(() => route.continue().catch(() => undefined));
    });
    const again = await filters(page);
    const healing2 = again.getByRole('link', { name: 'Healing', exact: true });
    await healing2.click();
    await expect(healing2).toHaveAttribute('aria-current', 'true');
    await again.getByRole('link', { name: 'Clear filters' }).click();
    await expect(healing2).not.toHaveAttribute('aria-current', 'true');
    await expect.poll(() => held.length).toBeGreaterThan(0);
    await page.unroute(navigation);
    await Promise.all(held.map((go) => go()));
    await expect(page).toHaveURL(/\/moderation$/);
    await expect(listItems(page)).toHaveCount(20);
    await expect(healing2).not.toHaveAttribute('aria-current', 'true');
    // A later choice builds on the cleared filters, not the dropped one.
    await option(again, 'Newest first').click();
    await expect(page).toHaveURL(/\/moderation\?sort=newest$/);
    await expect(titles(page).first()).toHaveText('Two moderators at once');

    // A format chosen after a state tab, before the tab's page has loaded, keeps the new state.
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation`);
    await expect(listItems(page)).toHaveCount(20);
    held.length = 0;
    await page.route(navigation, (route) => {
      held.push(() => route.continue().catch(() => undefined));
    });
    await tab(page, 'Being edited').click();
    await expect(tab(page, 'Being edited')).toHaveAttribute(
      'aria-current',
      'page',
    );
    const third = await filters(page);
    const thirdFormat = third.getByLabel('Format', { exact: true });
    await chooseOption(thirdFormat, 'Video (1)');
    await expectChosen(thirdFormat, 'Video (1)');
    await expect(tab(page, 'Being edited')).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect.poll(() => held.length).toBeGreaterThan(0);
    await page.unroute(navigation);
    await Promise.all(held.map((go) => go()));
    await expect(page).toHaveURL(/\/moderation\?state=editing&format=video$/);
    await expect(page.locator('[data-list-empty]')).toContainText(
      'No stories match these filters.',
    );
    // Back: the tabs and filters follow the address again.
    await page.goBack();
    await expect(page).not.toHaveURL(/format=video/);
    await expectChosen(
      (await filters(page)).getByLabel('Format', { exact: true }),
      'All formats',
    );
  });

  // On Waiting for review, the time turns orange after 2 days and red after 7.
  // The time is our server's, whatever the device's clock is set to.
  for (const [clock, days] of [
    ['right', 0],
    ['3 days slow', -3],
    ['3 days fast', 3],
  ] as const) {
    test(`the Waiting column shows how long each story has waited, orange after 2 days and red after 7, on a device whose clock is ${clock} (REQ-MOD-040, REQ-MOD-136)`, async ({
      page,
    }) => {
      await page.clock.install({ time: Date.now() + days * DAY });
      // The stub's stories have fixed times: the list is answered as if it were `now` there.
      let now = '2026-11-08T10:00:00.000Z';
      await page.route(
        (url) => url.pathname === '/v1/moderation/stories',
        async (route) => {
          const response = await route.fetch();
          const json = await response.json();
          const moved = Date.now() - Date.parse(now);
          for (const s of json.data)
            s.since = new Date(Date.parse(s.since) + moved).toISOString();
          return route.fulfill({ response, json });
        },
      );
      await useSession(page, 'moderator-waiting');
      await page.goto(`${WEB_SIGNED_IN_URL}/moderation`);
      const waiting = (id: string) =>
        page.locator(`[data-list-item="${id}"] [data-list-waiting]`);
      // Sent 1 November 09:05: 7 days and 55 minutes.
      await expect(waiting('mod_video')).toHaveText(/7 days$/);
      await expect(waiting('mod_video')).toHaveAttribute(
        'data-list-waiting',
        'overdue',
      );
      // Sent 2 November 04:05: 6 days.
      await expect(waiting('mod_wait_20')).toHaveText(/6 days$/);
      await expect(waiting('mod_wait_20')).toHaveAttribute(
        'data-list-waiting',
        'late',
      );
      // 2 hours 14 minutes and a half, so the seconds this takes don't matter.
      now = '2026-11-01T11:19:30.000Z';
      await page.reload();
      await expect(waiting('mod_video')).toHaveText(/2 h 14 min$/);
      await expect(waiting('mod_video')).toHaveAttribute(
        'data-list-waiting',
        '',
      );
      // All: a story waiting for review is coloured there too, one in another state never.
      now = '2026-11-05T10:00:00.000Z';
      await tab(page, 'All').click();
      await expect(waiting('mod_video')).toHaveText(/4 days$/);
      await expect(waiting('mod_video')).toHaveAttribute(
        'data-list-waiting',
        'late',
      );
      await expect(page.getByRole('main')).not.toContainText('Waiting:');
      now = '2026-11-30T10:00:00.000Z';
      await page.goto(
        `${WEB_SIGNED_IN_URL}/moderation?state=all&sort=newest&q=a`,
      );
      const rows = listItems(page);
      await expect(rows.first()).toBeVisible();
      for (const row of await rows.all())
        await expect(row.locator('[data-list-waiting]')).toHaveAttribute(
          'data-list-waiting',
          (await row.locator('[data-list-state]').textContent())?.startsWith(
            'Waiting for review',
          )
            ? 'overdue'
            : '',
        );
      await page.goto(`${WEB_SIGNED_IN_URL}/moderation`);
      // Other tabs: the same time, "In this state", never coloured.
      // A story only this tab has: the list before it also has times without a colour.
      await tab(page, 'Being edited').click();
      await expect(waiting('mod_editing')).toHaveAttribute(
        'data-list-waiting',
        '',
      );
    });
  }

  // Phones: the tabs scroll sideways; the panel folds into "Filters and sort (N)".
  test('on a phone the filters fold into “Filters and sort”, counting those on (REQ-MOD-044)', async ({
    page,
  }, info) => {
    test.skip(info.project.name !== 'phone-320', 'phones only');
    await useSession(page, 'moderator-phone');
    await page.goto(
      `${WEB_SIGNED_IN_URL}/moderation?format=video&theme=healing`,
    );
    const toggle = page.getByRole('button', { name: 'Filters and sort (2)' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(
      page.getByRole('region', { name: 'Filters and sort' }),
    ).toBeHidden();
    await expect(titles(page)).toHaveText(['The night I stopped running']);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const panel = page.getByRole('region', { name: 'Filters and sort' });
    await expect(panel.getByLabel('Format', { exact: true })).toHaveValue(
      'video',
    );
    await toggle.click();
    await expect(panel).toBeHidden();
    // The tabs scroll sideways inside themselves; the page doesn't.
    const strip = page.locator('[data-state-tabs]');
    expect(await strip.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
      true,
    );
    await expectNoHorizontalOverflow(page);
  });

  // The owner, 2026-12-29: a waiting story that can't be approved yet has its own tab, for both roles.
  for (const role of ['moderator', 'admin']) {
    test(`stories that can’t be approved yet are on “Processing / cooldown”, each with what it waits for, and open from there: ${role} (REQ-MOD-023, REQ-MOD-026, REQ-MOD-027, REQ-MOD-051, REQ-MOD-092, REQ-MOD-170, REQ-MOD-172, REQ-MOD-173)`, async ({
      page,
    }) => {
      await useSession(page, fresh(`${role}-processing`));
      await page.goto(`${WEB_SIGNED_IN_URL}/moderation`);
      const own = tab(page, 'Processing / cooldown');
      await expect(own).toHaveText('Processing / cooldown(3)');
      await expect(tabs(page).nth(1)).toHaveText('Processing / cooldown(3)');
      await own.click();
      await expect(page).toHaveURL(/\/moderation\?state=processing$/);
      await expect(titles(page)).toHaveText([
        'Just uploaded',
        'Still arriving',
        'Nearly there',
      ]);
      const waits = page.locator('[data-list-wait]');
      await expect(waits).toHaveText([
        'Can be approved from 1 November 2026 at 14:06',
        'Video being processed',
        'Transcript being made',
      ]);
      for (const wait of await waits.all()) await expect(wait).toBeVisible();
      await expectNoHorizontalOverflow(page);

      // Still being processed: the page says so instead of playing it.
      await titles(page).filter({ hasText: 'Still arriving' }).click();
      await expect(page.getByRole('main')).toContainText(
        'Its video is being processed.',
      );
      await expect(page.locator('[data-player] iframe')).toHaveCount(0);
      await expect(page.getByRole('list', { name: 'Themes' })).toContainText(
        'Healing',
      );
      await page.goBack();

      // Processed, its upload link still live: it plays, but only an Admin may go on.
      await titles(page).filter({ hasText: 'Just uploaded' }).click();
      await expect(page.locator('[data-player] iframe')).toBeVisible();
      await decisions(page).getByRole('button', { name: 'Approve' }).click();
      await expect(
        page.locator('[data-decision-refused]').locator('p').first(),
      ).toHaveText(
        'The video is still being processed. You can approve it from 1 November 2026 at 14:06.',
      );
      await expect(
        page.getByRole('button', { name: 'Approve anyway' }),
      ).toHaveCount(role === 'admin' ? 1 : 0);

      // Sent back from there, it leaves the tab.
      await decisions(page).getByRole('button', { name: 'Send back' }).click();
      await page
        .getByLabel('Your note to the person')
        .fill('Could you say a little more?');
      await page.getByRole('button', { name: 'Send back' }).last().click();
      await expect(notice(page)).toHaveText(
        'Sent back. The person can read your note.',
      );
      await page.goto(`${WEB_SIGNED_IN_URL}/moderation?state=processing`);
      await expect(titles(page)).toHaveText(['Still arriving', 'Nearly there']);
      await expect(own).toHaveText('Processing / cooldown(2)');
    });
  }

  const reviewWait = (page: Page) => page.locator('[data-review-wait]');
  const reviewStatus = (page: Page) => page.locator('[data-review-status]');

  for (const role of ['moderator', 'admin'])
    test(`the page of a story that can’t be approved yet says so before the story, with the list’s reason, once: ${role} (REQ-MOD-051, REQ-MOD-173, REQ-MOD-188, REQ-MOD-189)`, async ({
      page,
    }) => {
      await useSession(page, fresh(`${role}-wait`));
      for (const [id, words] of [
        ['mod_cooldown', 'It can be approved from 1 November 2026 at 14:06.'],
        [
          'mod_encoding',
          'Its video is being processed. Reload the page in a few minutes to watch it.',
        ],
        ['mod_transcribing', 'Its transcript is being made.'],
      ]) {
        await page.goto(`${WEB_SIGNED_IN_URL}/moderation/${id}`);
        await expect(reviewWait(page)).toHaveText(
          `This story can’t be approved yet. ${words}`,
        );
        await expect(reviewStatus(page)).toHaveText('Processing / cooldown');
        await expect(page.locator('[data-media-note]')).toHaveCount(0);
        const [warning, title] = await Promise.all([
          reviewWait(page).boundingBox(),
          page.getByRole('heading', { level: 1 }).boundingBox(),
        ]);
        expect(warning?.y).toBeLessThan(title?.y ?? 0);
        // The decisions stay as on any waiting story.
        for (const name of ['Approve', 'Send back', 'Reject'])
          await expect(
            decisions(page).getByRole('button', { name, exact: true }),
          ).toBeEnabled();
      }
      // Any other story has no warning.
      for (const [id, label] of [
        ['mod_video', 'Waiting for review'],
        ['mod_processing', 'Waiting for review'],
        ['mod_published', 'Published'],
      ]) {
        await page.goto(`${WEB_SIGNED_IN_URL}/moderation/${id}`);
        await expect(reviewStatus(page)).toHaveText(label);
        await expect(reviewWait(page)).toHaveCount(0);
      }
    });

  /** The story's next answers, changed by `change`. */
  const answersChange = (
    page: Page,
    id: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    change: (body: any) => void,
  ) =>
    page.route(`**/v1/moderation/stories/${id}`, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch({
        headers: { ...route.request().headers(), 'if-none-match': '' },
      });
      const body = await response.json();
      change(body);
      return route.fulfill({ response, json: body });
    });
  const backInView = (page: Page) =>
    page.evaluate(() => window.dispatchEvent(new Event('focus')));

  test('the warning goes by itself once the wait ends, and leaves a note being typed and the decisions alone (REQ-MOD-052, REQ-MOD-190)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-wait-ends'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_cooldown`);
    await expect(reviewWait(page)).toBeVisible();
    await decisions(page).getByRole('button', { name: 'Send back' }).click();
    const note = page.getByLabel('Your note to the person');
    await note.fill('Could you say a little');
    await answersChange(page, 'mod_cooldown', (body) => {
      body.approvalWait = null;
    });
    await backInView(page);
    await expect(reviewWait(page)).toHaveCount(0);
    await expect(reviewStatus(page)).toHaveText('Waiting for review');
    await expect(page.locator('[data-review-stale]')).toHaveCount(0);
    await expect(note).toBeFocused();
    await expect(note).toHaveValue('Could you say a little');
    await expect(
      decisions(page).getByRole('button', { name: 'Send back' }),
    ).toBeEnabled();
  });

  test('the page checks the wait by itself every minute, one check at a time (REQ-MOD-052, REQ-MOD-190)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-wait-minute'));
    await page.clock.install();
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_cooldown`);
    await expect(reviewWait(page)).toBeVisible();
    // The first check's answer is slow, and still has the wait; the next one's is without it.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let asked = 0;
    await page.route('**/v1/moderation/stories/mod_cooldown', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const mine = ++asked;
      const response = await route.fetch({
        headers: { ...route.request().headers(), 'if-none-match': '' },
      });
      const body = await response.json();
      if (mine === 1) await held;
      else body.approvalWait = null;
      return route.fulfill({ response, json: body });
    });
    await page.clock.fastForward(61_000);
    await expect.poll(() => asked).toBe(1);
    // Back in view before that answer: the page waits for it and asks for no other, so no older
    // answer can come after a newer one. A later request has been answered when it is counted.
    await backInView(page);
    await page.evaluate(() => fetch('/health').then((r) => r.text()));
    expect(asked).toBe(1);
    const first = page.waitForResponse('**/v1/moderation/stories/mod_cooldown');
    release();
    await (await first).finished();
    await expect(reviewWait(page)).toBeVisible();
    await page.clock.fastForward(61_000);
    await expect(reviewWait(page)).toHaveCount(0);
    expect(asked).toBe(2);
    // A screen reader hears the change.
    await expect(
      page.getByRole('status').filter({ hasText: 'Waiting for review' }),
    ).toBeVisible();
  });

  test('a video processed while its page is open is no longer called one being processed: the story changed, and the page offers a reload (REQ-MOD-051, REQ-MOD-052, REQ-MOD-190)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-processed'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_encoding`);
    await expect(reviewWait(page)).toBeVisible();
    await answersChange(page, 'mod_encoding', (body) => {
      body.approvalWait = null;
      body.media[0].processing = 'ready';
      // The database counts a processed file as a change of the story.
      body.version += 1;
    });
    await backInView(page);
    await expect(page.locator('[data-review-stale]')).toBeVisible();
    await expect(reviewWait(page)).toHaveCount(0);
    await expect(page.locator('[data-media-note]')).toHaveCount(0);
  });

  test('a story sent back while its video is still being processed: the open page says it changed, and still why there is no player (REQ-MOD-051, REQ-MOD-052, REQ-MOD-190)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-back-unprocessed'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_encoding`);
    await expect(reviewWait(page)).toBeVisible();
    await answersChange(page, 'mod_encoding', (body) => {
      body.approvalWait = null;
      body.status = 'editing';
      body.version += 1;
    });
    await backInView(page);
    await expect(page.locator('[data-review-stale]')).toBeVisible();
    await expect(reviewWait(page)).toHaveCount(0);
    await expect(page.locator('[data-media-note]')).toHaveText(
      'This video is still being processed. Reload the page in a few minutes to watch it.',
    );
  });

  test('an answer without the wait, from an api-admin older than the page, shows no warning and no error (REQ-MOD-188)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-old-api'));
    await answersChange(page, 'mod_cooldown', (body) => {
      delete body.approvalWait;
    });
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_cooldown`);
    await expect(reviewStatus(page)).toHaveText('Waiting for review');
    await expect(reviewWait(page)).toHaveCount(0);
    await expect(page.locator('[data-moderation-error]')).toHaveCount(0);
  });

  test('a story decided between two pages of “All” is listed once, as last read (REQ-MOD-174)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-again'));
    // The next page brings the first page's first story again, rejected since.
    let first: { id: string } | undefined;
    await page.route('**/v1/moderation/stories?*', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      if (!route.request().url().includes('cursor=')) first = body.data[0];
      else body.data.push({ ...first, state: 'rejected', approvalWait: null });
      return route.fulfill({ response, json: body });
    });
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation?state=all`);
    await expect(listItems(page)).toHaveCount(20);
    await page.getByRole('button', { name: 'Show more' }).click();
    await expect(listItems(page)).toHaveCount(33);
    const again = page.locator(`[data-list-item="${first?.id}"]`);
    await expect(again).toHaveCount(1);
    await expect(again.locator('[data-list-state]')).toHaveText('Rejected');
  });

  // The owner, 2026-12-29: every story the other tabs hold, at once.
  for (const role of ['moderator', 'admin']) {
    test(`“All” lists every story of the other tabs once, each with its own state, and filters, sorts and pages them: ${role} (REQ-MOD-023, REQ-MOD-025, REQ-MOD-026, REQ-MOD-027, REQ-MOD-029, REQ-MOD-036, REQ-MOD-038, REQ-MOD-174, REQ-MOD-175)`, async ({
      page,
    }) => {
      const admin = role === 'admin';
      await useSession(page, fresh(`${role}-all`));
      await page.goto(`${WEB_SIGNED_IN_URL}/moderation`);
      const total = admin ? 34 : 33;
      await expect(tabs(page).last()).toHaveText(`All(${total})`);
      const counts = await page.locator('[data-state-count]').allTextContents();
      const [all, ...others] = counts
        .map((c) => Number(c.replace(/\D/g, '')))
        .reverse();
      expect(others.reduce((a, b) => a + b)).toBe(all);

      await tabs(page).last().click();
      await expect(page).toHaveURL(/\/moderation\?state=all$/);
      await expect(listItems(page)).toHaveCount(20);
      await page.getByRole('button', { name: 'Show more' }).click();
      await expect(listItems(page)).toHaveCount(total);
      await expect(page.getByRole('button', { name: 'Show more' })).toHaveCount(
        0,
      );
      const ids = await listItems(page).evaluateAll((rows) =>
        rows.map((r) => r.getAttribute('data-list-item')),
      );
      expect(new Set(ids).size).toBe(total);

      // Each shows its own state, on a card too, with its reason or mark.
      const state = (title: string) =>
        listItems(page)
          .filter({ has: page.getByRole('link', { name: title, exact: true }) })
          .locator('[data-list-state]');
      for (const [title, says] of [
        ['The night I stopped running', 'Waiting for review'],
        ['Still arriving', 'Processing / cooldownVideo being processed'],
        ['Nearly there', 'Processing / cooldownTranscript being made'],
        ['Waiting for a word', 'Sent back by a moderator'],
        ['The letter I never sent', 'Taken down by a moderator'],
        ['Not for this site', 'Rejected'],
        ...(admin ? [['Half written', 'Draft, never sent']] : []),
      ]) {
        await expect(state(title)).toHaveText(says);
        await expect(
          state(title).locator('[data-slot=status-badge]'),
        ).toBeVisible();
      }
      await expect(
        titles(page).filter({ hasText: 'Half written' }),
      ).toHaveCount(admin ? 1 : 0);
      await expectNoHorizontalOverflow(page);

      // The filters and sorts work across the states.
      const panel = await filters(page);
      const format = panel.getByLabel('Format', { exact: true });
      const formats = await optionLabels(format);
      const each = formats.slice(1).map((l) => Number(l.replace(/\D/g, '')));
      expect(each.reduce((a, b) => a + b)).toBe(total);
      await panel.getByLabel('Search titles').fill('half written');
      await panel.getByLabel('Search titles').press('Enter');
      if (admin) await expect(titles(page)).toHaveText(['Half written']);
      else {
        await expect(page.locator('[data-list-empty]')).toBeVisible();
        expect(
          (
            await optionLabels(
              (await filters(page)).getByLabel('Format', { exact: true }),
            )
          ).slice(1),
        ).toEqual(['Video (0)', 'Audio (0)', 'Written (0)']);
      }
      await page.goto(`${WEB_SIGNED_IN_URL}/moderation?state=all&sort=oldest`);
      // The draft was started before any other story was sent.
      const first = titles(page).first();
      // For a Moderator, one sent back before the oldest waiting story was sent.
      if (admin) await expect(first).toHaveText('Half written');
      else await expect(first).toHaveText('Waiting for a word');
    });
  }

  // The owner, 2026-12-29: "Hope" stood one letter a line in a narrow Themes column.
  test('no word in a tag, badge or column heading is split across lines, on any tab at any width; the table fits its column (REQ-MOD-043)', async ({
    page,
  }, info) => {
    const LONG = 'Recovery from addiction and alcoholism';
    const TITLES = [
      'Test video: approved and taken down after every deploy',
      'A very long title about everything that happened that winter, and all that came after it',
      'Short',
    ];
    let themesOf: (row: number) => string[] = () => [];
    await page.route(
      (url) => url.pathname === '/v1/moderation/stories',
      async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        json.data.forEach((s: Record<string, unknown>, row: number) => {
          s['title'] = TITLES[row % TITLES.length];
          s['themes'] = themesOf(row).map((name) => ({ id: name, name }));
          // The AI check's longest words too, on every row.
          s['aiCheck'] = {
            state: ['waitingForTranscript', 'queued', 'missingTranscript'][
              row % 3
            ],
            main: null,
          };
        });
        return route.fulfill({ response, json });
      },
    );
    await useSession(page, fresh('admin-whole-words'));
    const widths = info.project.name.startsWith('desktop')
      ? [1280, 1440, 1730, 1920]
      : [page.viewportSize()?.width ?? 0];
    for (const [kind, themes] of [
      ['short', () => ['Hope']],
      [
        'mixed',
        (row: number) =>
          [
            ['Hope'],
            [LONG],
            ['Hope', 'Forgiveness', 'Discouragement', 'Reconciliation', LONG],
            // Wider than any column: it may break, so that nothing overflows.
            ['Hope', 'Loremipsumdolorsitametconsectetur'.repeat(2)],
          ][row % 4],
      ],
    ] as const) {
      themesOf = themes;
      for (const state of [
        'pending',
        'processing',
        'editing',
        'hidden',
        'rejected',
        'draft',
        'all',
      ]) {
        await page.goto(`${WEB_SIGNED_IN_URL}/moderation?state=${state}`);
        await expect(listItems(page).first()).toBeVisible();
        for (const width of widths) {
          await page.setViewportSize({
            width,
            height: page.viewportSize()?.height ?? 800,
          });
          const at = `${state}, ${kind} themes, ${width} px`;
          await expectWholeWords(page, at);
          await expectNoHorizontalOverflow(page);
          const past = await page
            .locator('[data-list-column]')
            .evaluate((column) => {
              const table = column.querySelector('table');
              return (
                (table?.getBoundingClientRect().right ?? Infinity) -
                column.getBoundingClientRect().right
              );
            });
          expect(past, `the table fits its column: ${at}`).toBeLessThanOrEqual(
            0.5,
          );
        }
      }
    }
  });

  test('an Admin also lists drafts never sent, and opens one (REQ-ADM-028, REQ-MOD-025, REQ-MOD-048)', async ({
    page,
  }) => {
    await useSession(page, 'admin-drafts');
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation`);
    await expect(tab(page, 'Drafts never sent')).toHaveText(
      'Drafts never sent(1)',
    );
    await tab(page, 'Drafts never sent').click();
    await expect(page).toHaveURL(/\?state=draft$/);
    await expect(titles(page)).toHaveText(['Half written']);
    await expect(
      listItems(page).first().locator('[data-list-sent]'),
    ).toHaveText('Never sent');
    await listItems(page).first().getByRole('link').click();
    await expect(page.locator('[data-review-status]')).toHaveText(
      'Draft, never sent',
    );
    await expect(page.getByRole('main')).toContainText('Never sent for review');
    // Nothing to decide: only an Admin's Delete.
    await expect(decisions(page).getByRole('button')).toHaveText(['Delete']);
  });

  // Admins delete a story in any state, after one question; Moderators never see it.
  test('an Admin deletes a story after “This can’t be undone”; a moderator has no Delete (REQ-MOD-079)', async ({
    page,
  }) => {
    await useSession(page, fresh('admin-deletes'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_published`);
    await decisions(page).getByRole('button', { name: 'Delete' }).click();
    const confirm = page.locator('[data-confirm-delete]');
    await expect(confirm).toContainText('This can’t be undone.');
    await expect(confirm).toContainText('it comes off the site');
    // Keep it: nothing happens.
    await confirm.getByRole('button', { name: 'Keep it' }).click();
    await expect(confirm).toHaveCount(0);
    await expect(page.locator('[data-review-status]')).toHaveText('Published');
    await decisions(page).getByRole('button', { name: 'Delete' }).click();
    // Focus lands on the question, never on the danger button.
    await expect(
      confirm.getByText('Delete this story for good?'),
    ).toBeFocused();
    await expect(
      confirm.getByRole('button', { name: 'Delete story' }),
    ).not.toBeFocused();
    await confirm.getByRole('button', { name: 'Delete story' }).click();
    await expect(notice(page)).toHaveText(
      'Deleted. The story and its files are gone.',
    );
    await expect(page.locator('[data-review-gone]')).toBeVisible();

    // A moderator, on any story: no Delete.
    await useSession(page, fresh('moderator-no-delete'));
    for (const id of ['mod_published', 'mod_video', 'mod_rejected']) {
      await page.goto(`${WEB_SIGNED_IN_URL}/moderation/${id}`);
      await expect(page.locator('[data-review-status]')).toBeVisible();
      await expect(
        page.getByRole('button', { name: 'Delete', exact: true }),
      ).toHaveCount(0);
    }
  });

  // Joel, 2026-11-20: a rejection or a take-down can be overturned.
  test('a rejected story can be put back in the waiting list, then decided again (REQ-MOD-072)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-puts-back'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_rejected`);
    await expect(page.locator('#decide-heading')).toHaveText(
      'Overturn the rejection',
    );
    // No note and no question: it goes back as it was.
    await decisions(page)
      .getByRole('button', { name: 'Put back in the waiting list' })
      .click();
    await expect(notice(page)).toHaveText(
      'Put back in the waiting list. Any moderator can decide it again.',
    );
    await expect(page.locator('[data-review-status]')).toHaveText(
      'Waiting for review',
    );
    await expect(page.locator('[data-history-entry]').last()).toContainText(
      'Put back in the waiting list by e2e-moderator@heisreal.today',
    );
    await expect(page.locator('[data-decisions] button')).toHaveText([
      'Approve',
      'Send back',
      'Reject',
    ]);
    await decisions(page).getByRole('button', { name: 'Approve' }).click();
    await expect(page.locator('[data-review-status]')).toHaveText('Published');
  });

  for (const [format, reason, words] of [
    [
      'video',
      'too_long',
      'Sent back automatically: the video is longer than we can take',
    ],
    [
      'audio',
      'too_big',
      'Sent back automatically: the recording is bigger than we can take',
    ],
    [
      'video',
      'unreadable',
      'Sent back automatically: the video couldn’t be processed',
    ],
    ['video', null, null],
  ] as const) {
    test(`putting back a rejected story ${reason ? `whose ${format} file is ${reason} says it was sent back automatically` : 'whose new state can’t be read confirms only the step'} (REQ-MOD-167, REQ-MOD-186, REQ-MOD-187)`, async ({
      page,
    }) => {
      await useSession(page, fresh('moderator-put-back'));
      let put = false;
      await page.route(
        '**/v1/moderation/stories/mod_rejected',
        async (route) => {
          if (!put || route.request().method() !== 'GET')
            return route.continue();
          if (!reason) return route.fulfill({ status: 503, json: {} });
          const response = await route.fetch({
            headers: { ...route.request().headers(), 'if-none-match': '' },
          });
          const body = await response.json();
          body.primaryFormat = format;
          body.status = 'editing';
          body.statusLog.push({
            action: 'fileUnusable',
            status: 'editing',
            actor: 'system',
            comment: null,
            unusableReason: reason,
            staffEmail: null,
            at: body.statusLog.at(-1).at,
          });
          return route.fulfill({ response, json: body });
        },
      );
      await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_rejected`);
      const button = decisions(page).getByRole('button', {
        name: 'Put back in the waiting list',
      });
      await expect(button).toBeVisible();
      put = true;
      await button.click();
      await expect(notice(page)).toHaveText(
        words ? `${words}.` : 'Put back in the waiting list.',
      );
      if (!words) return;
      await expect(page.locator('[data-review-status]')).toHaveText(
        'Sent back automatically: its file can’t be used',
      );
      await expect(
        page.locator('[data-history-entry="fileUnusable"] strong'),
      ).toHaveText(words);
      await expect(page.getByRole('main')).not.toContainText(
        'Any moderator can decide it again',
      );
      await expectNoHorizontalOverflow(page);
    });
  }

  test('a rejected story can be approved straight away', async ({ page }) => {
    await useSession(page, fresh('moderator-overturns'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_rejected`);
    await decisions(page).getByRole('button', { name: 'Approve' }).click();
    await expect(notice(page)).toHaveText('Approved. It’s on the site now.');
    await expect(page.locator('[data-review-status]')).toHaveText('Published');
  });

  test('any taken-down story can be shown again, sent back or rejected; a rejected one sent back (REQ-MOD-068)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-rejects-hidden'));
    for (const id of ['mod_taken_down', 'mod_hidden_by_site']) {
      await page.goto(`${WEB_SIGNED_IN_URL}/moderation/${id}`);
      await expect(page.locator('#decide-heading')).toHaveText('Taken down');
      await expect(page.locator('[data-decisions] button')).toHaveText([
        'Show again',
        'Send back',
        'Reject',
      ]);
    }
    // Taken down by a moderator, then rejected with a note.
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_taken_down`);
    await decisions(page).getByRole('button', { name: 'Reject' }).click();
    await page
      .getByLabel('Your note to the person')
      .fill('Thank you for sharing this. We can’t name the people in it.');
    await decisions(page).getByRole('button', { name: 'Reject' }).click();
    await expect(notice(page)).toHaveText(
      'Rejected. The person can read your note.',
    );
    await expect(page.locator('[data-review-status]')).toHaveText('Rejected');
    // Then sent back after all: the person can change it.
    await decisions(page).getByRole('button', { name: 'Send back' }).click();
    await page
      .getByLabel('Your note to the person')
      .fill('Please leave out the surnames and send it again.');
    await decisions(page).getByRole('button', { name: 'Send back' }).click();
    await expect(notice(page)).toHaveText(
      'Sent back. The person can read your note.',
    );
    await expect(page.locator('[data-review-status]')).toHaveText(
      'Sent back by a moderator',
    );
  });

  // Take down on the story's public page, for moderators only.
  test('a moderator takes a story down from its public page; others never see the button (REQ-LOOK-014, REQ-MOD-060)', async ({
    page,
  }) => {
    const story = `${WEB_SIGNED_IN_URL}/stories/test-story-walking-skeleton`;
    const takeDown = page.locator('[data-take-down]');
    // A visitor, and a signed-in User, see the story with no Take down.
    await page.goto('/stories/test-story-walking-skeleton');
    await expect(page.locator('[data-story-text]')).toBeVisible();
    await expect(takeDown).toHaveCount(0);
    await useSession(page, 'user-reader');
    await page.goto(story);
    await expect(accountButton(page)).toBeVisible();
    await expect(page.locator('[data-story-text]')).toBeVisible();
    await expect(takeDown).toHaveCount(0);

    await useSession(page, fresh('moderator-public'));
    await page.goto(story);
    await takeDown.getByRole('button', { name: 'Take down' }).click();
    const reason = page.getByLabel('Why it’s being taken down');
    await expect(reason).toBeFocused();
    await expect(takeDown).toContainText('The person can read this');
    const confirm = takeDown.getByRole('button', { name: 'Take down' });
    await expect(confirm).toBeDisabled();
    // Why it's greyed out, under it and read with it.
    await expect(confirm).toHaveAccessibleDescription('Write a reason first.');
    await reason.fill('Someone named in it asked us to check it first.');
    await expect(takeDown.getByText('Write a reason first.')).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    await confirm.click();
    await expect(page.locator('[data-take-down-notice]')).toHaveText(
      'Taken down. It stays off the site until a moderator shows it again.',
    );
    await takeDown.getByRole('link', { name: 'Open its review page' }).click();
    await expect(page.locator('[data-review-status]')).toHaveText(
      'Taken down by a moderator',
    );
    await expect(page.locator('[data-history-entry]').last()).toContainText(
      'Someone named in it asked us to check it first.',
    );
  });

  const UNFORESEEN = {
    title: 'Internal server error',
    status: 500,
    cause: 'TypeError: it broke',
  };
  const PICTURE_CHECK = {
    title: 'Bad gateway',
    status: 502,
    code: 'bunny_unavailable',
    detail: 'The picture couldn’t be checked.',
    cause: 'Not a story’s picture',
  };

  test('when the list can’t be loaded, a moderator reads what failed, why and the status, with its reference (REQ-ERR-051, REQ-ERR-008)', async ({
    page,
  }) => {
    await useSession(page, 'moderator-fails');
    await failWith(page, '**/v1/moderation/stories?*', {
      title: 'Internal server error',
      status: 500,
      cause: 'DatabaseQueryError: <b>The query timed out.</b>',
    });
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation`);
    // The cause is text: its tags show as they are.
    await expect(page.locator('[data-moderation-error]')).toHaveText(
      withReference(
        'The stories couldn’t be loaded. DatabaseQueryError: <b>The query timed out.</b>. Internal server error (500)',
      ),
    );

    // An answer that couldn't be read has no status to give: its own message is the cause.
    await page.unroute('**/v1/moderation/stories?*');
    await page.route('**/v1/moderation/stories?*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: {
          'access-control-allow-origin': new URL(WEB_SIGNED_IN_URL).origin,
        },
        body: '{"data":',
      }),
    );
    await page.reload();
    await expect(page.locator('[data-moderation-error]')).toHaveText(
      withReference(
        'The stories couldn’t be loaded. The answer could not be read: SyntaxError.',
      ),
    );
  });

  test('a failed approval tells the moderator why, and long causes fit the screen; a mistake they can fix keeps its words (REQ-ERR-051, REQ-ERR-016)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-approval-fails'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_written`);
    const approve = page.getByRole('button', { name: 'Approve', exact: true });
    const refused = page.locator('[data-decision-refused]');
    const url = '**/v1/moderation/stories/*/approve';

    await failWith(page, url, PICTURE_CHECK);
    await approve.click();
    await expect(refused).toHaveText(
      withReference(
        'The picture couldn’t be checked. Not a story’s picture. bunny_unavailable (502)',
      ),
    );

    await page.unroute(url);
    await failWith(page, url, {
      title: 'Internal server error',
      status: 500,
      cause: 'x'.repeat(1000),
    });
    await approve.click();
    await expect(refused).toContainText('The story couldn’t be approved. xxx');
    await expectNoHorizontalOverflow(page);

    await page.unroute(url);
    await failWith(page, url, {
      title: 'Conflict',
      status: 409,
      code: 'picture_changed_at_bunny',
      detail: 'The picture changed at Bunny.',
    });
    await approve.click();
    await expect(refused).toHaveText(
      'The picture changed at Bunny. Send it back so the person sends again.',
    );
  });

  test('while the database restarts, the place where it was tried says what failed and why, and the countdown stays at the bottom (REQ-ERR-025, REQ-ERR-051)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-restarting'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_written`);
    await failWith(page, '**/v1/moderation/stories/*/approve', {
      title: 'Service restarting',
      status: 503,
      code: 'service_restarting',
      detail:
        'Our compute is currently restarting. Please try again in a few minutes.',
      retryAfterSeconds: 119,
      cause: 'DatabaseUnavailableError: The database is unavailable',
    });
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(page.locator('[data-decision-refused]')).toHaveText(
      withReference(
        'The story couldn’t be approved. Our compute is currently restarting. Please try again in a few minutes. DatabaseUnavailableError: The database is unavailable. service_restarting (503)',
      ),
    );
    await expect(page.locator('[data-restarting-notice]')).toContainText(
      'Please try again in about',
    );
  });

  test('an answer that worked but held nothing shows the reference that request sent (REQ-ERR-010, REQ-ERR-051)', async ({
    page,
  }) => {
    await useSession(page, 'moderator-empty');
    await page.route('**/v1/moderation/stories?*', (route) =>
      route.request().method() === 'OPTIONS'
        ? route.fallback()
        : route.fulfill({
            status: 200,
            headers: {
              'access-control-allow-origin': new URL(WEB_SIGNED_IN_URL).origin,
            },
          }),
    );
    // The page may ask again: what it shows belongs to the last request.
    const sent: string[] = [];
    page.on('request', (request) => {
      if (
        request.url().includes('/v1/moderation/stories?') &&
        request.method() === 'GET'
      )
        sent.push(sentReference(request));
    });
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation`);
    const problem = page.locator('[data-moderation-error]');
    await expect(problem).toHaveText(
      withReference('The stories couldn’t be loaded. The answer was empty.'),
    );
    expect(await shownReference(problem)).toBe(sent.at(-1));
  });

  test('a decision refused because the role was taken away says what wasn’t done (REQ-ERR-051)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-demoted'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_written`);
    await failWith(page, '**/v1/moderation/stories/*/approve', {
      title: 'Forbidden',
      status: 403,
      code: 'role_required',
      detail: 'This needs the Moderator role or higher',
      requiredRole: 'Moderator',
    });
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(page.locator('[data-decision-refused]')).toHaveText(
      withReference(
        'The story couldn’t be approved. This needs the Moderator role or higher. role_required (403)',
      ),
    );
  });

  test('a block that fails never repeats the sender’s email or IP address (REQ-ERR-032, REQ-ERR-051)', async ({
    page,
  }) => {
    await useSession(page, fresh('admin-block-fails'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_video`);
    await failWith(page, '**/v1/admin/block-list/**', UNFORESEEN);
    for (const line of ['[data-sender-email]', '[data-sender-ip]']) {
      const sender = page.locator(line);
      await sender.getByRole('button', { name: 'Block' }).click();
      await sender.getByRole('button', { name: 'Block' }).click();
      await expect(sender.getByRole('alert')).toHaveText(
        withReference(
          'The sender couldn’t be blocked. TypeError: it broke. Internal server error (500)',
        ),
      );
    }
  });

  test('a take-down that fails on the public story page never says why, even to a moderator (REQ-ERR-001, REQ-ERR-002)', async ({
    page,
  }) => {
    await useSession(page, fresh('moderator-public-fails'));
    const generic = withReference(
      'Something went wrong. Please try again later.',
    );
    const story = `${WEB_SIGNED_IN_URL}/stories/test-story-walking-skeleton`;
    const takeDown = page.locator('[data-take-down]');
    await page.goto(story);
    const hide = '**/v1/moderation/stories/*/hide';
    await failWith(page, hide, PICTURE_CHECK);
    await takeDown.getByRole('button', { name: 'Take down' }).click();
    await page
      .getByLabel('Why it’s being taken down')
      .fill('Someone named in it asked us to check it first.');
    await takeDown.getByRole('button', { name: 'Take down' }).click();
    await expect(takeDown.locator('[data-decision-refused]')).toHaveText(
      generic,
    );

    // The same when the story can't be read for it.
    await failWith(page, '**/v1/moderation/stories/*', PICTURE_CHECK);
    await page.reload();
    await takeDown.getByRole('button', { name: 'Take down' }).click();
    await expect(page.locator('[data-take-down-notice]')).toHaveText(generic);
  });

  test('only for moderators and up: a User is told so and sees no stories (REQ-ERR-018)', async ({
    page,
  }) => {
    await useSession(page, 'user-not-moderator');
    for (const path of ['/moderation', '/moderation/mod_video']) {
      await page.goto(`${WEB_SIGNED_IN_URL}${path}`);
      await expect(page.locator('[data-admin-refused]')).toHaveText(
        'This page is for moderators.',
      );
      await expect(page.locator('[data-list-item]')).toHaveCount(0);
      await expect(page.locator('[data-history]')).toHaveCount(0);
      // Nor any staff link in the menu.
      await expect(
        page.getByRole('navigation', { name: 'Admin pages' }).getByRole('link'),
      ).toHaveCount(0);
    }
  });

  test('an admin’s menu has Moderation beside the admin pages (REQ-MOD-018)', async ({
    page,
  }) => {
    await useSession(page, 'admin-menu');
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation`);
    await expect(listItems(page)).toHaveCount(20);
    await expect(
      page.getByRole('navigation', { name: 'Admin pages' }).getByRole('link'),
    ).toHaveText([
      'Moderation',
      'AI check',
      'AI Test Dataset',
      'Consent & legal',
      'Get ready texts',
      'Submission limits',
      'Themes',
      'Staff',
      'Block list',
    ]);
  });

  test('an admin, never a moderator, sees whether a story may be shared on social media, with the version agreed to (REQ-MOD-191)', async ({
    page,
  }) => {
    const sharing = page.locator('[data-review-sharing]');
    await useSession(page, 'moderator-no-sharing');
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_video`);
    await expect(page.locator('[data-history-entry]').first()).toBeVisible();
    await expect(sharing).toHaveCount(0);

    await useSession(page, fresh('admin-sharing'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_video`);
    await expect(sharing).toContainText('Social media: allowed');
    await expect(sharing).toContainText(
      'The person agreed on 10 Nov 2026 to us sharing this story on social media. Only admins see this.',
    );
    // Version 0, not the latest: only version 1 names WhatsApp.
    await sharing.getByText('Read what they agreed to (version 0)').click();
    const text = sharing.getByRole('region', {
      name: 'The social media sharing consent, version 0',
    });
    await expect(text).toContainText('YouTube, Instagram, TikTok and Facebook');
    await expect(text).not.toContainText('WhatsApp');

    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_written`);
    await expect(sharing).toContainText('Social media: not allowed');
    await expect(sharing).toContainText(
      'The person hasn’t agreed to this, so don’t share this story on social media.',
    );
  });

  test('an admin, never a moderator, sees the email and address a story was sent with, and blocks each on the page (EM-1, EM-2) (REQ-ACC-046, REQ-ACC-050, REQ-ACC-051, REQ-ACC-052, REQ-ACC-053, REQ-MOD-022)', async ({
    page,
  }) => {
    await useSession(page, 'moderator-no-sender');
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_video`);
    await expect(page.locator('[data-history-entry]').first()).toBeVisible();
    await expect(page.locator('[data-sender]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Block' })).toHaveCount(0);

    await useSession(page, fresh('admin-blocks'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_video`);
    const email = page.locator('[data-sender-email]');
    const ip = page.locator('[data-sender-ip]');
    await expect(email).toContainText(
      'Sent with email robin.test@example.com. Only admins see this.',
    );
    await expect(ip).toContainText(
      'Sent from IP address 203.0.113.7. Only admins see this, for 30 days.',
    );
    await expect(page.locator('[data-sender]').getByRole('link')).toHaveCount(
      0,
    );
    // Block, then a short confirm; Cancel changes nothing.
    await email.getByRole('button', { name: 'Block' }).click();
    await expect(email).toContainText(
      'Block robin.test@example.com? It stays until an Admin removes it.',
    );
    await email.getByRole('button', { name: 'Cancel' }).click();
    await expect(email.locator('[data-sender-blocked]')).toHaveCount(0);
    await email.getByRole('button', { name: 'Block' }).click();
    // The note box starts with the story's title and when it was sent; the Admin adds why.
    const note = email.getByLabel('Why is it blocked?');
    await expect(note).toBeFocused();
    await expect(note).toHaveValue(
      /^Story "The night I stopped running" \(sent \d{1,2} \w{3,4} \d{4}\): $/,
    );
    await page.keyboard.type('Advert spam.');
    await email.getByRole('button', { name: 'Block' }).click();
    await expect(email.locator('[data-sender-blocked]')).toHaveText('Blocked');
    await expect(page).toHaveURL(/\/moderation\/mod_video$/);
    // The address still has its own button.
    await expect(ip.getByRole('button', { name: 'Block' })).toBeVisible();
    // Opened again, the page says it's blocked; so does the Block list page.
    await page.reload();
    await expect(email.locator('[data-sender-blocked]')).toHaveText('Blocked');
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/block-list`);
    await expect(
      page.locator('[data-blocked="robin.test@example.com"] [data-block-note]'),
    ).toHaveText(
      /^Story "The night I stopped running" \(sent .+\): Advert spam\.$/,
    );

    // A story whose address is past 30 days shows only its email, here already blocked.
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_written`);
    await expect(page.locator('[data-sender-ip]')).toHaveCount(0);
    await expect(
      page.locator('[data-sender-email] [data-sender-blocked]'),
    ).toHaveText('Blocked');
  });

  test('the history names the staff member who took each action, to staff (EM-1) (REQ-MOD-014, REQ-MOD-015)', async ({
    page,
  }) => {
    await useSession(page, fresh('admin-approves-named'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_video`);
    await decisions(page).getByRole('button', { name: 'Approve' }).click();
    await expect(notice(page)).toHaveText('Approved. It’s on the site now.');
    await expect(page.locator('[data-history-entry]').last()).toContainText(
      'Approved by e2e-admin@heisreal.today',
    );
  });
});

test('the stub api-admin’s moderation answers fit the contract', async ({
  request,
}, info) => {
  test.skip(info.project.name !== 'desktop-1280', 'one device');
  const contract = new Contract('api-admin.yaml');
  // Its own session: the decisions below change it.
  const mine = fresh('moderator-contract');
  const check = async (path: string, session = mine) => {
    const res = await request.get(`${STUB_USER_URL}${path}`, {
      headers: { authorization: `Bearer ${fixtureToken(session)}` },
    });
    const text = await res.text();
    expect(
      contract.problems({
        method: 'GET',
        path: new URL(res.url()).pathname,
        status: res.status(),
        contentType: res.headers()['content-type'] ?? null,
        body: text === '' ? undefined : JSON.parse(text),
      }),
      path,
    ).toEqual([]);
    return { status: res.status(), body: text ? JSON.parse(text) : undefined };
  };
  const first = await check('/v1/moderation/stories');
  const second = await check(
    `/v1/moderation/stories?cursor=${first.body.nextCursor}`,
  );
  const listed = [...first.body.data, ...second.body.data];
  for (const state of [
    'processing',
    'editing',
    'hidden',
    'rejected',
    'all&limit=50',
  ]) {
    listed.push(
      ...(await check(`/v1/moderation/stories?state=${state}`)).body.data,
    );
  }
  listed.push(
    ...(
      await check('/v1/moderation/stories?state=draft', fresh('admin-contract'))
    ).body.data,
  );
  for (const s of listed) {
    expect((await check(`/v1/moderation/stories/${s.id}`)).status).toBe(
      s.state === 'draft' ? 404 : 200,
    );
  }
  // An Admin's view carries the address it was sent from (block list).
  expect(
    (await check('/v1/moderation/stories/mod_video', 'admin-contract')).body
      .senderIp,
  ).toBe('203.0.113.7');
  expect(
    (await check('/v1/moderation/stories/mod_video', 'admin-contract')).body
      .senderEmail,
  ).toBe('robin.test@example.com');
  for (const id of ['mod_published', 'mod_taken_down']) {
    expect((await check(`/v1/moderation/stories/${id}`)).status).toBe(200);
  }
  expect(
    (await check('/v1/moderation/stories/mod_draft', fresh('admin-contract')))
      .status,
  ).toBe(200);
  // Filtered (one format and stacked themes, as browse), sorted and paged; the counts (an
  // Admin's with drafts). A repeated format, or more than 10 themes, is refused, as browse
  // refuses it.
  for (const sort of ['oldest', 'newest', 'changed']) {
    const filtered = await check(
      `/v1/moderation/stories?q=story&format=written&theme=doubt&theme=healing&sort=${sort}`,
    );
    expect(filtered.status).toBe(200);
    const paged = await check(`/v1/moderation/stories?sort=${sort}`);
    expect(
      (
        await check(
          `/v1/moderation/stories?sort=${sort}&cursor=${paged.body.nextCursor}`,
        )
      ).status,
    ).toBe(200);
  }
  expect(first.body.counts.states).not.toHaveProperty('draft');
  expect(
    (await check('/v1/moderation/stories', fresh('admin-contract'))).body.counts
      .states,
  ).toHaveProperty('draft', 1);
  for (const bad of [
    'q=',
    'format=film',
    'format=video&format=audio',
    Array.from({ length: 11 }, (_, i) => `theme=t${i}`).join('&'),
    'sort=random',
    'limit=0',
  ]) {
    expect((await check(`/v1/moderation/stories?${bad}`)).status, bad).toBe(
      400,
    );
  }
  expect((await check('/v1/moderation/stories?state=draft')).status).toBe(403);
  // The decisions' answers too: applied, a missing note, a stale tag, a refusal.
  const post = async (path: string, body: unknown, ifMatch?: string) => {
    const res = await request.post(`${STUB_USER_URL}${path}`, {
      headers: {
        authorization: `Bearer ${fixtureToken(mine)}`,
        ...(ifMatch ? { 'if-match': ifMatch } : {}),
      },
      data: body,
    });
    const text = await res.text();
    expect(
      contract.problems({
        method: 'POST',
        path: new URL(res.url()).pathname,
        status: res.status(),
        contentType: res.headers()['content-type'] ?? null,
        body: text === '' ? undefined : JSON.parse(text),
      }),
      path,
    ).toEqual([]);
    return res.status();
  };
  const { body: published } = await check(
    '/v1/moderation/stories/mod_published',
  );
  const tag = `"${published.reviewTag}"`;
  expect(await post('/v1/moderation/stories/mod_published/hide', {}, tag)).toBe(
    400,
  );
  expect(
    await post(
      '/v1/moderation/stories/mod_published/hide',
      { reason: 'Checking.' },
      '"old"',
    ),
  ).toBe(412);
  expect(
    await post('/v1/moderation/stories/mod_published/approve', {}, tag),
  ).toBe(409);
  expect(
    await post(
      '/v1/moderation/stories/mod_published/hide',
      { reason: 'Checking.' },
      tag,
    ),
  ).toBe(200);
  expect(
    await post(
      '/v1/moderation/stories/mod_cooldown/approve',
      {},
      '"mod_cooldown-1"',
    ),
  ).toBe(409);
  expect((await check('/v1/moderation/stories/no_such')).status).toBe(404);
  expect((await check('/v1/moderation/stories', 'user-x')).status).toBe(403);
  // An Admin's Delete: Moderators refused; no If-Match, then gone.
  const admin = fresh('admin-contract-delete');
  const remove = async (session: string) => {
    const res = await request.delete(
      `${STUB_USER_URL}/v1/moderation/stories/mod_written`,
      { headers: { authorization: `Bearer ${fixtureToken(session)}` } },
    );
    const text = await res.text();
    expect(
      contract.problems({
        method: 'DELETE',
        path: new URL(res.url()).pathname,
        status: res.status(),
        contentType: res.headers()['content-type'] ?? null,
        body: text === '' ? undefined : JSON.parse(text),
      }),
    ).toEqual([]);
    return res.status();
  };
  expect(await remove(mine)).toBe(403);
  expect(await remove(admin)).toBe(204);
  expect(await remove(admin)).toBe(404);
  expect(
    (await check('/v1/moderation/stories/mod_written', admin)).status,
  ).toBe(404);
});

// DT-3: every time is shown in UK time, whoever is looking. The browser is in New York, so a
// time shown in the viewer's own zone (or the runner's, UTC in CI) reads differently. The
// story's history is moved to the night the clocks went back (25 October 2026, 01:00 UTC): one
// time in British Summer Time the evening before, one in the last hour of it, and one in the
// first hour of GMT, which reads the same 01:30 as the hour before.
test.describe('times for a viewer abroad', () => {
  test.use({ timezoneId: 'America/New_York' });
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop',
    );
  });

  test('a story’s history and sent time are in UK time for a moderator in New York, either side of the clocks going back (REQ-LOOK-047)', async ({
    page,
  }) => {
    const times = [
      ['2026-10-24T22:30:00.000Z', '24 October 2026 at 23:30'],
      ['2026-10-25T00:30:00.000Z', '25 October 2026 at 01:30'],
      ['2026-10-25T01:30:00.000Z', '25 October 2026 at 01:30'],
    ] as const;
    await page.route(
      `${STUB_USER_URL}/v1/moderation/stories/mod_written`,
      async (route) => {
        const response = await route.fetch();
        const story = await response.json();
        expect(story.statusLog).toHaveLength(times.length);
        story.statusLog = story.statusLog.map(
          (e: { at: string }, i: number) => ({ ...e, at: times[i][0] }),
        );
        story.submittedAt = times[2][0];
        await route.fulfill({ response, json: story });
      },
    );
    await useSession(page, fresh('moderator-abroad'));
    await page.goto(`${WEB_SIGNED_IN_URL}/moderation/mod_written`);
    expect(
      await page.evaluate(
        () => Intl.DateTimeFormat().resolvedOptions().timeZone,
      ),
    ).toBe('America/New_York');
    await expect(page.getByRole('main')).toContainText(
      `Sent for review ${times[2][1]} by Anonymous`,
    );
    await expect(page.locator('[data-history-entry] time')).toHaveText(
      times.map(([, shown]) => shown),
    );
  });
});
