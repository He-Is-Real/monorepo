import { randomUUID } from 'node:crypto';
import { expect, type Locator, type Page, test } from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import {
  chooseOption,
  expectAllTargets,
  expectFocusedAndUncovered,
  expectNoHorizontalOverflow,
  failWith,
  optionLabels,
  withReference,
} from './helpers';
import { sentReference, shownReference } from './no-answer';
import { WEB_SIGNED_IN_URL } from './servers';

// /admin/limits: an admin sees the limits in force in plain words with
// their units, changes one, confirms the change and it's saved; a save on limits another admin
// changed meanwhile asks to reload; anyone else is refused. The page and its confirmation fit
// every device; the behaviour runs on one phone and one desktop. The stub api-admin
// (stub-api-user.mjs) keeps each test's limits apart by its session.
// Joel, 2026-11-17: one group at a time, from a side list (768 px and up) or a "Group"
// drop-down (phones), with a save bar that lists every unsaved change.

async function useSession(page: Page, session: string) {
  await page.addInitScript(
    (s) => window.localStorage.setItem('e2e-session', s),
    session,
  );
}

/** Shows a group: the "Group" drop-down on phones, the side list from 768 px. */
async function showGroup(page: Page, name: string) {
  // The limits have loaded, so the drop-down or the side list is there.
  await expect(page.locator('[data-limit]').first()).toBeVisible();
  const select = page.getByLabel('Group', { exact: true });
  if (await select.isVisible()) {
    // A group with an error reads "<name> (needs fixing)".
    await chooseOption(select, new RegExp(`^${name}`));
  } else {
    await page
      .getByRole('group', { name: 'Limit groups' })
      .getByRole('button', { name: new RegExp(`^${name}`) })
      .click();
  }
}

const saveBar = (page: Page) => page.locator('[data-save-bar]');
const saveButton = (page: Page) =>
  saveBar(page).getByRole('button', { name: 'Save', exact: true });

/**
 * Records where the save bar is on the screen in every frame from now on that has it and the focus
 * in `box`. The function returned waits until the bar has stayed put for 20 frames, then gives each
 * place it was in.
 */
async function watchSaveBar(page: Page, box: Locator) {
  const places = await box.evaluateHandle((el) => {
    const seen: { top: number; frames: number }[] = [];
    const look = () => {
      const bar = document.querySelector('[data-save-bar]');
      if (bar && document.activeElement === el) {
        const top = Math.round(bar.getBoundingClientRect().top);
        const last = seen.at(-1);
        if (last?.top === top) last.frames++;
        else seen.push({ top, frames: 1 });
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
    return seen;
  });
  return async () => {
    await expect
      .poll(() => places.evaluate((seen) => seen.at(-1)?.frames ?? 0))
      .toBeGreaterThanOrEqual(20);
    return places.evaluate((seen) => seen.map(({ top }) => top));
  };
}

test('/admin/limits fits with 44 px targets, and its save bar and confirmation fit the screen', async ({
  page,
}) => {
  await useSession(page, `admin-${randomUUID().slice(0, 8)}`);
  await page.goto(`${WEB_SIGNED_IN_URL}/admin/limits`);
  // First load: Written stories.
  await expect(page.getByLabel('Longest story')).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
  // The longest units and notes.
  await showGroup(page, 'Deleting old stories');
  await expect(
    page.getByLabel('Keep a story we didn’t accept for'),
  ).toHaveValue('90');
  await expectNoHorizontalOverflow(page);
  // The longest group: two sections, with notes beside two of the boxes.
  await showGroup(page, 'Media and uploads');
  const video = page.getByLabel('Largest video file');
  await expect(video).toHaveValue('4096');
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
  await video.fill('2048');
  // Its longest message, in its last box, with the save bar up.
  const time = page.getByLabel('Time allowed to upload a picture');
  await time.fill('200');
  await saveButton(page).click();
  await expect(time).toBeFocused();
  await expectFocusedAndUncovered(time);
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
  await time.fill('270');
  await showGroup(page, 'Rate limit');
  const weekly = page.getByLabel('Stories one person can send for review');
  await weekly.fill('2');
  await expect(saveBar(page)).toContainText('2 changes not saved yet');
  // The box being typed in stays visible above the save bar (Codex review of #237).
  await expectFocusedAndUncovered(weekly);
  await expectNoHorizontalOverflow(page);
  await expectAllTargets(page);
  await saveButton(page).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText(
    'Largest video file: 4,096 MB → 2,048 MB',
  );
  await expect(confirm).toContainText(
    'Stories one person can send for review: 1 per 7 days → 2 per 7 days',
  );
  await expectNoHorizontalOverflow(page);
});

// Joel, 2026-11-17: the "Group" drop-down was the browser's plain list in Firefox. On a computer
// (a mouse or trackpad) it's the site's themed list in every browser; here in a window narrow
// enough for the drop-down (under 768 px).
test.describe('the Group drop-down on a computer', () => {
  test.use({ viewport: { width: 700, height: 900 } });
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== 'desktop-1280', 'a computer');
  });

  test('opens the themed list and switches the group, by mouse and by keyboard (REQ-ADM-016)', async ({
    page,
  }) => {
    await useSession(page, `admin-${randomUUID().slice(0, 8)}`);
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/limits`);
    await expect(page.getByLabel('Longest story')).toBeVisible();
    const group = page.getByLabel('Group', { exact: true });
    await expect(group).toHaveAttribute('data-slot', 'select-trigger');

    await group.click();
    const list = page.getByRole('listbox');
    const surface = await list.evaluate((el) => {
      const probe = document.createElement('div');
      probe.style.color = 'var(--popover)';
      document.body.append(probe);
      const popover = getComputedStyle(probe).color;
      probe.remove();
      return { popover, background: getComputedStyle(el).backgroundColor };
    });
    expect(surface.background).toBe(surface.popover);
    for (const option of await list.getByRole('option').all())
      expect((await option.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(
        43.99,
      );
    // By mouse.
    await list.getByRole('option', { name: 'Media and uploads' }).click();
    await expect(list).toHaveCount(0);
    await expect(page.getByLabel('Largest video file')).toBeVisible();
    await expect(page.getByLabel('Longest story')).toHaveCount(0);

    // By keyboard: the list opens on the chosen group; the next one down is
    // Deleting old stories.
    await expect(group).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(
      list.getByRole('option', { name: 'Media and uploads' }),
    ).toBeFocused();
    await page.keyboard.press('ArrowDown');
    // The highlight moves a moment after the key (Radix); Enter picks what is highlighted.
    await expect(
      list.getByRole('option', { name: 'Deleting old stories' }),
    ).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(list).toHaveCount(0);
    await expect(
      page.getByLabel('Keep a story we didn’t accept for'),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });
});

test.describe('/admin/limits', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop',
    );
  });

  test('an admin changes a limit, confirms, and it is saved (REQ-ADM-015, REQ-ADM-016, REQ-ADM-017, REQ-ADM-018)', async ({
    page,
  }) => {
    await useSession(page, `admin-${randomUUID().slice(0, 8)}`);
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/limits`);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Submission limits' }),
    ).toBeVisible();
    // Linked from the other admin page, and back.
    await expect(
      page
        .getByRole('navigation', { name: 'Admin pages' })
        .getByRole('link', { name: 'Consent & legal' }),
    ).toHaveAttribute('href', '/admin/consent');
    // Pre-filled with what's in force, in the page's units; Written stories first.
    await expect(page.getByLabel('Longest story')).toBeVisible();
    await expect(saveBar(page)).toHaveCount(0);
    await showGroup(page, 'Media and uploads');
    const video = page.getByLabel('Largest video file');
    await expect(video).toHaveValue('4096');
    await expect(
      page.getByLabel('Longest playing time, video or audio'),
    ).toHaveValue('15');

    // A change shows the save bar at once; Undo puts the saved values back.
    await video.fill('3000');
    await expect(video).toHaveAttribute('data-changed', '');
    await expect(saveBar(page)).toContainText('1 change not saved yet');
    await expect(saveBar(page)).toContainText(
      'Largest video file: 4,096 → 3,000 MB',
    );
    await saveBar(page).getByRole('button', { name: 'Undo' }).click();
    await expect(video).toHaveValue('4096');
    await expect(saveBar(page)).toHaveCount(0);

    // A value out of bounds in a group that isn't shown: Save shows that group, marks and
    // focuses the field, and nothing is asked.
    await video.fill('99999');
    await showGroup(page, 'Rate limit');
    await expect(video).toHaveCount(0);
    await saveButton(page).click();
    await expect(page.locator('[data-limit="videoMaxBytes"]')).toContainText(
      'Enter a whole number from 1 to 10,240 (MB).',
    );
    await expect(video).toBeFocused();
    // The group is marked in the side list or the drop-down.
    const select = page.getByLabel('Group', { exact: true });
    await expect(
      (await select.isVisible())
        ? select.locator('option', { hasText: 'Media and uploads' })
        : page
            .getByRole('group', { name: 'Limit groups' })
            .getByRole('button', { name: /^Media and uploads/ }),
    ).toContainText('eeds fixing');
    await expect(page.locator('[data-save-status="error"]')).toBeVisible();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    // Values typed in one group survive switching to another and back.
    await video.fill('2048');
    await showGroup(page, 'Rate limit');
    const weekly = page.getByLabel('Stories one person can send for review');
    await expect(weekly).toHaveValue('1');
    await weekly.fill('2');
    // How long the nightly clean-up keeps stories that won't be published.
    await showGroup(page, 'Deleting old stories');
    const rejected = page.getByLabel('Keep a story we didn’t accept for');
    await expect(rejected).toHaveValue('90');
    await expect(
      page.getByLabel('Keep a sent-back or edited story nobody touches for'),
    ).toHaveValue('186');
    await rejected.fill('60');
    await showGroup(page, 'Media and uploads');
    await expect(video).toHaveValue('2048');
    await expect(saveBar(page)).toContainText('3 changes not saved yet');

    await saveButton(page).click();
    // The "Are you sure?" step: focus on its question, not on Yes, save; Escape is
    // "no" and keeps the changes waiting.
    const confirm = page.getByRole('alertdialog', {
      name: 'Save these changes?',
    });
    await expect(confirm.getByText('Save these changes?')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(confirm).toHaveCount(0);
    await expect(saveBar(page)).toContainText('3 changes not saved yet');
    // Focus goes back to Save, where the step was opened.
    await expect(saveButton(page)).toBeFocused();
    await saveButton(page).click();
    await expect(confirm).toContainText('apply to everyone');
    await expect(confirm).toContainText(
      'Keep a story we didn’t accept for: 90 days after the decision → 60 days after the decision',
    );
    await expect(confirm).toContainText(
      'Largest video file: 4,096 MB → 2,048 MB',
    );
    await expect(confirm).toContainText(
      'Stories one person can send for review: 1 per 7 days → 2 per 7 days',
    );
    await confirm.getByRole('button', { name: 'Yes, save' }).click();
    await expect(page.locator('[data-save-status="done"]')).toHaveText(
      'Saved. The new limits apply now.',
    );
    await expect(saveBar(page)).toHaveCount(0);
    await page.reload();
    await showGroup(page, 'Media and uploads');
    await expect(page.getByLabel('Largest video file')).toHaveValue('2048');
    await showGroup(page, 'Rate limit');
    await expect(
      page.getByLabel('Stories one person can send for review'),
    ).toHaveValue('2');
    await showGroup(page, 'Deleting old stories');
    await expect(
      page.getByLabel('Keep a story we didn’t accept for'),
    ).toHaveValue('60');
  });

  // Joel, 2026-11-20: the largest picture file, in KB (1,024 bytes), from 200 KB to what the
  // longest picture upload time carries at 200 bytes a second (MA4 D: 7,080,000 bytes, 6,914 KB).
  test('an admin changes the largest picture file, confirms, and it is saved (REQ-ADM-033)', async ({
    page,
  }) => {
    await useSession(page, `admin-${randomUUID().slice(0, 8)}`);
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/limits`);
    await showGroup(page, 'Media and uploads');
    const picture = page.getByLabel('Largest picture file');
    await expect(picture).toHaveValue('3072');
    await expect(page.locator('[data-limit="imageMaxBytes"]')).toContainText(
      'Allowed 200–6,914',
    );
    await picture.fill('199');
    await saveButton(page).click();
    await expect(page.locator('[data-limit="imageMaxBytes"]')).toContainText(
      'Enter a whole number from 200 to 6,914 (KB).',
    );
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    await picture.fill('2048');
    await saveButton(page).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toContainText(
      'Largest picture file: 3,072 KB → 2,048 KB',
    );
    await confirm.getByRole('button', { name: 'Yes, save' }).click();
    await expect(page.locator('[data-save-status="done"]')).toHaveText(
      'Saved. The new limits apply now.',
    );
    await page.reload();
    await showGroup(page, 'Media and uploads');
    await expect(page.getByLabel('Largest picture file')).toHaveValue('2048');
  });

  test('the “Rate limit” group says which limits trusted submitters and Admins don’t have (REQ-SHR-044, REQ-SHR-190)', async ({
    page,
  }) => {
    await useSession(page, `admin-${randomUUID().slice(0, 8)}`);
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/limits`);
    await showGroup(page, 'Rate limit');
    const group = page.getByRole('group', { name: 'Rate limit' });
    await expect(group).toContainText(
      'Trusted submitters skip the draft, weekly and upload-count limits',
    );
    await expect(group).toContainText(
      'Neither upload limit below applies to Admins.',
    );
  });

  test('the “Media and uploads” group has a Media section, then an Uploads section, each with its note and its limits (REQ-ADM-045)', async ({
    page,
  }) => {
    await useSession(page, `admin-${randomUUID().slice(0, 8)}`);
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/limits`);
    await showGroup(page, 'Media and uploads');
    // The groups to pick from, in the side list or the drop-down.
    const select = page.getByLabel('Group', { exact: true });
    expect(
      (await select.isVisible())
        ? await optionLabels(select)
        : await page
            .getByRole('group', { name: 'Limit groups' })
            .getByRole('button')
            .allTextContents(),
    ).toEqual([
      'Written stories',
      'Themes',
      'Rate limit',
      'Media and uploads',
      'Deleting old stories',
    ]);

    const group = page.getByRole('group', { name: 'Media and uploads' });
    await expect(group.getByRole('heading')).toHaveText(['Media', 'Uploads']);
    const labels = (section: Locator) =>
      section
        .getByRole('textbox')
        .evaluateAll((boxes) =>
          boxes.map((box) => (box as HTMLInputElement).labels?.[0].textContent),
        );
    const media = group.getByRole('group', { name: 'Media', exact: true });
    await expect(media).toHaveAccessibleDescription(
      /^What the file itself may be.*Trusted submitters get the largest/,
    );
    expect(await labels(media)).toEqual([
      'Largest video file',
      'Largest audio file',
      'Largest picture file',
      'Longest playing time, video or audio',
    ]);
    const uploads = group.getByRole('group', { name: 'Uploads', exact: true });
    await expect(uploads).toHaveAccessibleDescription(
      /^How long someone has to send the file.*not how long it plays/,
    );
    expect(await labels(uploads)).toEqual([
      'Time allowed to upload a video',
      'Time allowed to upload an audio file',
      'Time allowed to upload a picture',
    ]);
    // A note about one limit is read with its box.
    await expect(
      page.getByLabel('Largest picture file'),
    ).toHaveAccessibleDescription(/^Allowed 200–6,914 For every story’s/);
    await expect(
      page.getByLabel('Time allowed to upload a picture'),
    ).toHaveAccessibleDescription(/^Allowed 10–590 .*200 bytes a second/);

    // With a wrong value in each section, a refused Save goes to the first one on the page.
    const upload = page.getByLabel('Time allowed to upload a video');
    const playing = page.getByLabel('Longest playing time, video or audio');
    await upload.fill('600');
    await playing.fill('999');
    await saveButton(page).click();
    await expect(playing).toBeFocused();

    // The save bar and the confirmation name each limit in full, in the page's order.
    await upload.fill('580');
    await playing.fill('20');
    await expect(
      saveBar(page).getByRole('listitem', { includeHidden: true }),
    ).toHaveText([
      'Longest playing time, video or audio: 15 → 20 minutes',
      'Time allowed to upload a video: 590 → 580 minutes',
    ]);
    await saveButton(page).click();
    await expect(
      page.getByRole('alertdialog').getByRole('listitem'),
    ).toHaveText([
      'Longest playing time, video or audio: 15 minutes → 20 minutes',
      'Time allowed to upload a video: 590 minutes → 580 minutes',
    ]);
  });

  // MA4 D (Joel, 2026-12-29): each upload time, in whole minutes.
  test('an admin sets the upload times in minutes, and the picture’s must carry the largest picture at 200 bytes a second (REQ-ADM-015, REQ-ADM-044, REQ-SHR-060, REQ-SHR-176)', async ({
    page,
  }) => {
    await useSession(page, `admin-${randomUUID().slice(0, 8)}`);
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/limits`);
    await showGroup(page, 'Media and uploads');
    const video = page.getByLabel('Time allowed to upload a video');
    await expect(video).toHaveValue('590');
    await expect(
      page.getByLabel('Time allowed to upload an audio file'),
    ).toHaveValue('120');
    await expect(
      page.locator('[data-limit="videoMaxUploadSeconds"]'),
    ).toContainText('Allowed 10–590');
    await video.fill('600');
    await saveButton(page).click();
    await expect(
      page.locator('[data-limit="videoMaxUploadSeconds"]'),
    ).toContainText('Enter a whole number from 10 to 590 (minutes).');
    await video.fill('240');
    await saveButton(page).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toContainText(
      'Time allowed to upload a video: 590 minutes → 240 minutes',
    );
    await confirm.getByRole('button', { name: 'Yes, save' }).click();
    await expect(page.locator('[data-save-status="done"]')).toHaveText(
      'Saved. The new limits apply now.',
    );

    // The picture's time can't fall below what the largest picture file needs (3,072 KB: 263
    // minutes at 200 bytes a second), and the file can't outgrow the time.
    await showGroup(page, 'Media and uploads');
    const time = page.getByLabel('Time allowed to upload a picture');
    await expect(time).toHaveValue('270');
    await time.fill('200');
    await saveButton(page).click();
    await expect(
      page.locator('[data-limit="imageMaxUploadSeconds"]'),
    ).toContainText(
      'A 3,072 KB picture needs at least 263 minutes to upload at the slowest speed we accept. Raise “Time allowed to upload a picture”, or lower “Largest picture file” under Media.',
    );
    await time.fill('270');
    await page.getByLabel('Largest picture file').fill('4000');
    await saveButton(page).click();
    await expect(page.locator('[data-limit="imageMaxBytes"]')).toContainText(
      'In 270 minutes a picture of at most 3,164 KB can be uploaded at the slowest speed we accept. Lower “Largest picture file”, or raise “Time allowed to upload a picture” under Uploads.',
    );
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await time.fill('400');
    await saveButton(page).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Yes, save' })
      .click();
    await expect(page.locator('[data-save-status="done"]')).toHaveText(
      'Saved. The new limits apply now.',
    );
    await page.reload();
    await showGroup(page, 'Media and uploads');
    await expect(
      page.getByLabel('Time allowed to upload a picture'),
    ).toHaveValue('400');
    await expect(page.getByLabel('Largest picture file')).toHaveValue('4000');
  });

  // The site scrolls smoothly, and the bar moves with the page where it ends (a phone): a press
  // that starts and ends in different places is no click, so Save did nothing.
  test('the save bar holds still from the moment it shows, so a press on Save always lands (REQ-ADM-016)', async ({
    page,
  }) => {
    await useSession(page, `admin-${randomUUID().slice(0, 8)}`);
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/limits`);
    await showGroup(page, 'Media and uploads');
    const picture = page.getByLabel('Largest picture file');
    await expect(picture).toHaveValue('3072');
    const toTheTop = () =>
      page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));

    // Typing in a box off the screen brings the box and the bar, both at once.
    await toTheTop();
    let places = await watchSaveBar(page, picture);
    await picture.fill('199');
    expect(await places(), 'where the bar was, typing').toHaveLength(1);
    await expectFocusedAndUncovered(picture);

    // A refused Save goes back to the box at once too.
    await saveButton(page).focus();
    await toTheTop();
    places = await watchSaveBar(page, picture);
    await saveButton(page).click();
    await expect(picture).toBeFocused();
    expect(await places(), 'where the bar was, refused').toHaveLength(1);
    await expectFocusedAndUncovered(picture);
  });

  test('a stale save (another admin saved meanwhile) is refused and asks to reload (REQ-SAV-001, REQ-ADM-019)', async ({
    browser,
  }) => {
    const session = `admin-${randomUUID().slice(0, 8)}`;
    const open = async () => {
      const page = await (await browser.newContext()).newPage();
      await useSession(page, session);
      await page.goto(`${WEB_SIGNED_IN_URL}/admin/limits`);
      await showGroup(page, 'Rate limit');
      await expect(
        page.getByLabel('Unfinished drafts one person can have'),
      ).toHaveValue('3');
      return page;
    };
    const mine = await open();
    const theirs = await open();
    const save = async (page: Page, drafts: string) => {
      await page
        .getByLabel('Unfinished drafts one person can have')
        .fill(drafts);
      await saveButton(page).click();
      await page.getByRole('button', { name: 'Yes, save' }).click();
    };
    // Theirs is saved before mine is sent, so mine is the stale one.
    await save(theirs, '4');
    await expect(theirs.locator('[data-save-status="done"]')).toBeVisible();
    await save(mine, '5');
    const stale = mine.locator('[data-save-status="stale"]');
    await expect(stale).toContainText('Someone else changed the limits');
    await stale.getByRole('button', { name: 'Reload' }).click();
    await showGroup(mine, 'Rate limit');
    await expect(
      mine.getByLabel('Unfinished drafts one person can have'),
    ).toHaveValue('4');
  });

  test('a save that fails says why, with that call’s reference (REQ-ERR-010, REQ-ERR-051)', async ({
    page,
  }) => {
    await useSession(page, `admin-${randomUUID().slice(0, 8)}`);
    const url = '**/v1/admin/submission-settings';
    await failWith(
      page,
      url,
      {
        title: 'Internal server error',
        status: 500,
        cause: 'TypeError: it broke',
      },
      'PUT',
    );
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/limits`);
    await showGroup(page, 'Rate limit');
    await page.getByLabel('Unfinished drafts one person can have').fill('4');
    await saveButton(page).click();
    const request = page.waitForRequest((r) => r.method() === 'PUT');
    await page.getByRole('button', { name: 'Yes, save' }).click();
    const sent = sentReference(await request);
    const error = page.locator('[data-save-status="error"]');
    await expect(error).toHaveText(
      withReference(
        'The limits couldn’t be saved. TypeError: it broke. Internal server error (500)',
      ),
    );
    expect(await shownReference(error)).toBe(sent);
  });

  test('only for admins: anyone else is told so and sees no limits', async ({
    page,
  }) => {
    await useSession(page, `user-${randomUUID().slice(0, 8)}`);
    await page.goto(`${WEB_SIGNED_IN_URL}/admin/limits`);
    await expect(page.locator('[data-admin-refused]')).toHaveText(
      'This page is for admins.',
    );
    await expect(page.locator('[data-limit]')).toHaveCount(0);
  });
});
