import { randomUUID } from 'node:crypto';
import {
  type APIRequestContext,
  expect,
  type Locator,
  type Page,
  test,
} from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import { fixtureToken, STUB_USER_URL, WEB_SIGNED_IN_URL } from './servers';

// The share page's text limits count characters as api-user and the database do (code points:
// an emoji is one), not UTF-16 units as a field's maxLength does. Only what is typed or pasted
// is cut to the room left, never the text around it, and a word being composed (an
// other-language keyboard) only once it is chosen. The first name, the description and the story
// text; the title's are in share.e2e.ts.

const SHARE = `${WEB_SIGNED_IN_URL}/share`;
const TEXT =
  'I was lost for years, and I did not think anyone could reach me. '.repeat(5);
const ART9 = /I agree to the testimony consent/;
const EMOJI = '🙏';

/** A new person for this test: their session in the stub, and in the page's storage. */
async function person(
  page: Page,
  request: APIRequestContext,
  seed: object = {},
) {
  const id = randomUUID().replace(/-/g, '');
  const res = await request.post(`${STUB_USER_URL}/__e2e/sessions/${id}`, {
    data: seed,
  });
  expect(res.status()).toBe(204);
  await page.addInitScript((session) => {
    window.localStorage.setItem('e2e-session', session);
  }, id);
  const auth = { authorization: `Bearer ${fixtureToken(id)}` };
  return {
    /** The person's stories as api-user has them. */
    stories: async () =>
      (
        await (
          await request.get(`${STUB_USER_URL}/v1/account/stories`, {
            headers: auth,
          })
        ).json()
      ).data as {
        description: string;
        body: string;
        bylineName: string | null;
      }[],
  };
}

const step = (page: Page, name: string) =>
  expect(
    page.getByRole('heading', { level: 2, name, exact: true }),
  ).toBeFocused();
const saved = (page: Page) =>
  expect(page.locator('[data-save-state]')).toHaveAttribute(
    'data-save-state',
    'saved',
  );

async function toWrite(page: Page) {
  await page.goto(SHARE);
  await page.getByRole('button', { name: 'Write my story' }).click();
  await step(page, 'Your story and your data');
  await page.locator('label').filter({ hasText: ART9 }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await step(page, 'Prepare your story');
  await page.getByRole('button', { name: 'Start writing' }).click();
  await step(page, 'Write your story');
}

async function toDetails(page: Page) {
  await toWrite(page);
  await page.getByLabel('Title').fill('Found');
  await page.getByLabel('Your story').fill(TEXT);
  await saved(page);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await step(page, 'Add some details');
}

const firstName = (page: Page) => page.getByLabel(/Your first name/);

/** Puts the cursor in the field at this character (code point), with nothing selected. */
const caretAt = (field: Locator, at: number) => select(field, at, at);
/** Selects the field's characters (code points) from `from` to `to`. */
const select = (field: Locator, from: number, to: number) =>
  field.evaluate(
    (el: HTMLInputElement | HTMLTextAreaElement, [a, b]) => {
      const units = (n: number) => [...el.value].slice(0, n).join('').length;
      el.focus();
      el.setSelectionRange(units(a), units(b));
    },
    [from, to],
  );

test.describe('behaviour', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'one phone and one desktop',
    );
  });

  test('an emoji counts as one character in the first name, the description and the story text, as the server counts it (REQ-SHR-002, REQ-SHR-036, REQ-SHR-037)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request);
    await toWrite(page);
    await page.getByLabel('Title').fill('Found');
    const story = page.getByLabel('Your story');
    await story.fill(EMOJI.repeat(10_001));
    await expect(story).toHaveValue(EMOJI.repeat(10_000));
    await expect(page.getByText('10,000 / 10,000 characters.')).toBeVisible();
    await saved(page);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await step(page, 'Add some details');
    await firstName(page).fill(EMOJI.repeat(81));
    await expect(firstName(page)).toHaveValue(EMOJI.repeat(80));
    const description = page.getByLabel(/Brief description/);
    await description.fill(EMOJI.repeat(5001));
    await expect(description).toHaveValue(EMOJI.repeat(5000));
    await saved(page);
    expect(await me.stories()).toMatchObject([
      {
        body: EMOJI.repeat(10_000),
        bylineName: EMOJI.repeat(80),
        description: EMOJI.repeat(5000),
      },
    ]);
  });

  test('in a full field, typing at the start or in the middle adds nothing and keeps all the text (REQ-SHR-002)', async ({
    page,
    request,
  }) => {
    await person(page, request);
    await toDetails(page);
    const name = firstName(page);
    const full = `${'a'.repeat(39)}${EMOJI.repeat(40)}z`;
    await name.fill(full);
    await expect(name).toHaveValue(full);
    await caretAt(name, 0);
    await page.keyboard.type('X');
    await caretAt(name, 40);
    await page.keyboard.type('Y');
    await expect(name).toHaveValue(full);
  });

  test('a paste too long for the room left over a selection keeps the text before and after it, and cuts only the paste (REQ-SHR-002)', async ({
    page,
    request,
  }) => {
    const me = await person(page, request);
    await toDetails(page);
    const name = firstName(page);
    // 78 characters: 2 left, and 4 more once the 4 emoji selected are replaced.
    const start = `Start${EMOJI.repeat(70)}end`;
    await name.fill(start);
    await select(name, 5, 9);
    await page.keyboard.insertText('ÉMILIE-ROSE');
    const kept = `StartÉMILIE${EMOJI.repeat(66)}end`;
    await expect(name).toHaveValue(kept);
    // The cursor stays after what was kept of the paste.
    await page.keyboard.press('Backspace');
    await expect(name).toHaveValue(`StartÉMILI${EMOJI.repeat(66)}end`);
    await saved(page);
    expect(await me.stories()).toMatchObject([
      { bylineName: `StartÉMILI${EMOJI.repeat(66)}end` },
    ]);
  });

  test('text being composed at the limit (an other-language keyboard) is not cut mid-word; once committed, what fits is kept (REQ-SHR-002)', async ({
    page,
    request,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'composition through Chromium’s CDP');
    const me = await person(page, request);
    await toDetails(page);
    const name = firstName(page);
    await name.fill(EMOJI.repeat(79));
    await name.focus();
    await page.keyboard.press('End');
    const cdp = await page.context().newCDPSession(page);
    for (const text of ['n', 'ni', 'nih', 'niha', 'nihao']) {
      await cdp.send('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
      await expect(name).toHaveValue(`${EMOJI.repeat(79)}${text}`);
    }
    await cdp.send('Input.insertText', { text: '你好' });
    await expect(name).toHaveValue(`${EMOJI.repeat(79)}你`);
    await saved(page);
    expect(await me.stories()).toMatchObject([
      { bylineName: `${EMOJI.repeat(79)}你` },
    ]);
  });

  // A text sent by another program can hold Windows line breaks (two characters each to the
  // server); a text area shows each as one.
  for (const [where, at, kept] of [
    ['the end', 30, `${'a'.repeat(10)}\n${'b'.repeat(8)}\n${'c'.repeat(9)}`],
    ['the middle', 5, `${'a'.repeat(9)}\n${'b'.repeat(8)}\n${'c'.repeat(10)}`],
  ] as const) {
    test(`in a story over a lowered limit that has Windows line breaks, one Backspace at ${where} takes out one character and nothing else (REQ-SHR-043)`, async ({
      page,
      request,
    }) => {
      const me = await person(page, request, {
        testimony: 3,
        settings: { storyTextMin: 1, storyTextMax: 20 },
        stories: [
          {
            id: 'windows',
            title: 'From Windows',
            body: `${'a'.repeat(10)}\r\n${'b'.repeat(8)}\r\n${'c'.repeat(10)}`,
            primaryFormat: 'written',
            themeIds: ['hope'],
          },
        ],
      });
      await page.goto(SHARE);
      await page
        .getByRole('button', { name: 'Continue “From Windows”' })
        .click();
      await step(page, 'Write your story');
      // The server's count of the text as it has it.
      await expect(page.getByText('32 / 20 characters.')).toBeVisible();
      const story = page.getByLabel('Your story');
      await caretAt(story, at);
      await page.keyboard.press('Backspace');
      await expect(story).toHaveValue(kept);
      await expect(
        page.getByText(`${kept.length} / 20 characters.`),
      ).toBeVisible();
      await expect.poll(async () => (await me.stories())[0].body).toBe(kept);
      // Typing while still over adds nothing, and takes nothing out.
      await page.keyboard.type('X');
      await expect(story).toHaveValue(kept);
    });
  }
});
