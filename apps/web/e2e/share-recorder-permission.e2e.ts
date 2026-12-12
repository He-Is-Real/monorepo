import { expect, type Page, test } from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import {
  clearCalls,
  FAKE_MEDIA,
  imitate,
  inClick,
  order,
  person,
  recorderScreen,
  toUpload,
} from './recorder';

// The share page's recorder and the browser's camera permission, in each state the browser can be
// in for this site: never answered, blocked, refused without a block. Chromium's fake question
// always answers Allow and is never shown, so these prove the page's side only: getUserMedia is
// called from the click, first, and a refusal's screen. What the browser says the site's setting
// is comes from `imitate`'s `permission`, and a refusal from its `__gumError`.

test.use(FAKE_MEDIA);

// eslint-disable-next-line no-empty-pattern
test.beforeEach(({}, info) => {
  test.skip(
    !BEHAVIOUR_DEVICES.includes(info.project.name),
    'one phone and one desktop',
  );
});

const refuse = (page: Page, refused: boolean) =>
  page.evaluate((r) => {
    const w = window as unknown as { __gumError?: string };
    if (r) w.__gumError = 'NotAllowedError';
    else delete w.__gumError;
  }, refused);

for (const [format, device] of [
  ['Video', 'camera'],
  ['Audio', 'microphone'],
] as const) {
  test(`never asked: “Turn on ${device}” calls getUserMedia first, from the click, before asking the browser anything else (REQ-SHR-165)`, async ({
    page,
    request,
  }) => {
    await person(page, request);
    await imitate(page, { permission: 'prompt' });
    await toUpload(page, format);
    await page.getByRole('button', { name: 'Record now' }).click();
    await clearCalls(page);
    await page.getByRole('button', { name: `Turn on ${device}` }).click();
    await expect(
      page.getByRole('button', { name: 'Record', exact: true }),
    ).toBeEnabled();
    // getUserMedia once, while the click's user activation was live, and before any
    // permissions.query or enumerateDevices: nothing is awaited before it.
    expect(await inClick(page)).toEqual([true]);
    const done = await order(page);
    expect(done[0]).toBe('gum');
    expect(done).not.toContain('query');
  });
}

test('blocked for the site: the page says how to allow it in the site’s settings, and Try again calls getUserMedia again (REQ-SHR-165, REQ-SHR-155)', async ({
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
    'Open this site’s settings: select the icon at the start of the address, or the camera icon in the address bar',
  );
  // Firefox's panel removes a block rather than offering Allow: both are named.
  await expect(blocked).toContainText(
    'Allow the camera and microphone, or remove the block.',
  );
  // The person allows it in the browser's settings, then Try again.
  await refuse(page, false);
  await blocked.getByRole('button', { name: 'Try again' }).click();
  await expect(
    page.getByRole('button', { name: 'Record', exact: true }),
  ).toBeEnabled();
  await expect.poll(() => inClick(page)).toEqual([true, true]);
});

test('refused with no block (the question closed, or the device’s settings): the page says so, and Try again calls getUserMedia again (REQ-SHR-165, REQ-SHR-155)', async ({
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
  await expect.poll(() => inClick(page)).toEqual([true, true]);
});
