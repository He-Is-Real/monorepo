import { expect, type Page, test } from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import {
  FAKE_MEDIA,
  imitate,
  person,
  recorderScreen,
  toUpload,
} from './recorder';

// The share page's recorder and the browser's camera question, in each state the browser can be
// in for this site: never answered, blocked, refused without a block. Chromium's fake question
// always answers Allow, so what the browser says the site's setting is comes from `imitate`'s
// `permission`, and a refusal from its `__gumError`.

test.use(FAKE_MEDIA);

// eslint-disable-next-line no-empty-pattern
test.beforeEach(({}, info) => {
  test.skip(
    !BEHAVIOUR_DEVICES.includes(info.project.name),
    'one phone and one desktop',
  );
});

const calls = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __inClick: boolean[] }).__inClick,
  );

const refuse = (page: Page, refused: boolean) =>
  page.evaluate((r) => {
    const w = window as unknown as { __gumError?: string };
    if (r) w.__gumError = 'NotAllowedError';
    else delete w.__gumError;
  }, refused);

test('never asked: “Turn on camera” asks the browser for the camera straight from the click, so the browser shows its question (REQ-SHR-165)', async ({
  page,
  request,
}) => {
  await person(page, request);
  await imitate(page, { permission: 'prompt' });
  await toUpload(page);
  await page.getByRole('button', { name: 'Record now' }).click();
  expect(await calls(page)).toEqual([]);
  await page.getByRole('button', { name: 'Turn on camera' }).click();
  await expect(
    page.getByRole('button', { name: 'Record', exact: true }),
  ).toBeEnabled();
  // One call, made while the click's user activation was live: the browser may ask.
  expect(await calls(page)).toEqual([true]);
});

test('blocked for the site: the page says to allow it from the address bar, and Try again asks the browser again (REQ-SHR-165, REQ-SHR-155)', async ({
  page,
  request,
}) => {
  await person(page, request);
  await imitate(page, { permission: 'denied' });
  await toUpload(page);
  await refuse(page, true);
  await page.getByRole('button', { name: 'Record now' }).click();
  await page.getByRole('button', { name: 'Turn on camera' }).click();
  const blocked = recorderScreen(page, 'blocked');
  await expect(blocked).toHaveAttribute('data-problem', 'denied');
  await expect(blocked).toHaveAttribute('data-site-blocked', 'true');
  await expect(blocked).toContainText(
    'Your browser is set to block them for this site',
  );
  await expect(blocked).toContainText(
    'Select the camera icon in the address bar',
  );
  await expect(blocked).toContainText('Set Camera and Microphone to Allow.');
  // The person allows it in the browser's settings, then Try again.
  await refuse(page, false);
  await blocked.getByRole('button', { name: 'Try again' }).click();
  await expect(
    page.getByRole('button', { name: 'Record', exact: true }),
  ).toBeEnabled();
  await expect.poll(() => calls(page)).toEqual([true, true]);
});

test('refused with no block (the question closed, or the device’s settings): Try again asks the browser again (REQ-SHR-165, REQ-SHR-155)', async ({
  page,
  request,
}) => {
  await person(page, request);
  await imitate(page, { permission: 'prompt' });
  await toUpload(page);
  await refuse(page, true);
  await page.getByRole('button', { name: 'Record now' }).click();
  await page.getByRole('button', { name: 'Turn on camera' }).click();
  const blocked = recorderScreen(page, 'blocked');
  await expect(blocked).toHaveAttribute('data-site-blocked', 'false');
  await expect(blocked).toContainText('The browser’s question was closed');
  await expect(blocked).toContainText(
    'Choose Try again. When your browser asks, choose Allow.',
  );
  await expect(blocked).toContainText('this device’s privacy settings');
  await blocked.getByRole('button', { name: 'Try again' }).click();
  await expect(blocked).toHaveAttribute('data-problem', 'denied');
  await expect.poll(() => calls(page)).toEqual([true, true]);
});
