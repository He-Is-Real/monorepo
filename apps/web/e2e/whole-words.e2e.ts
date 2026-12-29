import { expect, test } from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import { expectWholeWords } from './helpers';
import { WEB_SIGNED_IN_URL } from './servers';

// No word in a tag or status badge is split across lines, on each page that shows them besides the
// moderators' list (moderation.e2e.ts, every tab and width), My submissions (profile.e2e.ts) and the
// share review (share.e2e.ts).
for (const [path, label] of [
  ['/stories', 'article [data-slot=tag]'],
  ['/get-ready', '[data-slot=tag]'],
]) {
  test(`${path}: tags and badges keep their words whole (REQ-MOD-043)`, async ({
    page,
  }, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop',
    );
    await page.goto(`${WEB_SIGNED_IN_URL}${path}`);
    await expect(page.locator(`main ${label}`).first()).toBeVisible();
    await expectWholeWords(page, path);
  });
}
