import { randomUUID } from 'node:crypto';
import {
  expect,
  type Frame,
  type Locator,
  type Page,
  test,
} from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import {
  expectAllTargets,
  expectNoHorizontalOverflow,
  expectTarget,
  shots,
} from './helpers';
import { WEB_SIGNED_IN_URL } from './servers';

// The story page’s transcript (REQ-TRN-014, REQ-TRN-020; TC1, TC10, mockups 2 and 7). Stub stories:
// `transcript-video` (16:9, paragraphs from 0:00 to 1:02:05) and `transcript-audio` have
// transcripts; `video-story` has none. The stub's player (stub-api.mjs) speaks Player.js as
// Bunny's does: tests read what it received and move its time. The moderators' review page shows the
// same button and panel (REQ-TRN-024): `mod_video` (stub-api-user.mjs) has a transcript.

const VIDEO = '/stories/transcript-video';
/** From 1024 px the open transcript sits beside the player. */
const WIDE = 1024;

const transcriptButton = (page: Page) =>
  page.getByRole('button', { name: 'Transcript', exact: true });
const panel = (page: Page) => page.locator('[data-transcript]');
const paragraph = (page: Page, time: string) =>
  panel(page)
    .locator('li')
    .filter({ has: page.getByRole('button', { name: `Play from ${time}` }) });

/** Presses the button until the page has hydrated and it says it's open (or closed). */
async function toggle(page: Page, open: boolean) {
  const button = transcriptButton(page);
  await expect(async () => {
    if ((await button.getAttribute('aria-expanded')) !== String(open))
      await button.click();
    await expect(button).toHaveAttribute('aria-expanded', String(open), {
      timeout: 1_000,
    });
  }).toPass();
}

/** The story's player frame, once it has loaded the stub player (`address`: part of its src). */
async function playerFrame(
  page: Page,
  address = '/embed/1/8888',
): Promise<Frame> {
  let found: Frame | undefined;
  await expect
    .poll(() => {
      found = page.frames().find((f) => f.url().includes(address));
      return found?.url() ?? '';
    })
    .toContain('/embed/');
  return found as Frame;
}

const received = (frame: Frame) =>
  frame.evaluate(
    () =>
      (window as unknown as { received: { method: string; value?: unknown }[] })
        .received,
  );
const emitTime = (frame: Frame, seconds: number) =>
  frame.evaluate(
    (s) => (window as unknown as { emitTime(s: number): void }).emitTime(s),
    seconds,
  );

async function box(locator: Locator) {
  const b = await locator.boundingBox();
  if (!b) throw new Error('not shown');
  return b;
}

test('a story with a transcript shows a Transcript button beside Share, closed at first; open, it sits beside the player on wide screens and under it on phones (REQ-TRN-014)', async ({
  page,
}) => {
  await page.goto(VIDEO);
  const button = transcriptButton(page);
  const share = page.getByRole('button', { name: 'Share' });
  await expect(button).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  // Beside Share: the same row, Share first.
  const [b, s] = [await box(button), await box(share)];
  expect(b.x).toBeGreaterThan(s.x);
  await expect(panel(page)).toBeHidden();
  await expect(page.getByText('The first paragraph starts')).toBeHidden();

  await toggle(page, true);
  await expect(panel(page)).toBeVisible();
  await expect(page.getByText('The first paragraph starts')).toBeVisible();
  const player = await box(page.locator('[data-player]'));
  const opened = await box(panel(page));
  const width = page.viewportSize()?.width ?? 0;
  if (width >= WIDE) {
    // Beside the player, as tall as it.
    expect(opened.x).toBeGreaterThanOrEqual(player.x + player.width);
    expect(Math.abs(opened.y - player.y)).toBeLessThan(2);
    expect(Math.abs(opened.height - player.height)).toBeLessThan(2);
  } else {
    // Under the player and the button's row.
    const row = await box(button);
    expect(opened.y).toBeGreaterThanOrEqual(player.y + player.height);
    expect(opened.y).toBeGreaterThanOrEqual(row.y + row.height);
  }
  await expectNoHorizontalOverflow(page);
  await expectTarget(
    page,
    page.getByRole('button', { name: 'Play from 0:00' }),
  );
  await expectTarget(
    page,
    page.getByRole('button', { name: 'Close the transcript' }),
  );

  await page.getByRole('button', { name: 'Close the transcript' }).click();
  await expect(panel(page)).toBeHidden();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(button).toBeFocused();
});

test.describe('behaviour', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'behaviour devices',
    );
  });

  test('pressing a paragraph’s time plays the story from there, and the paragraph playing now is shaded and kept in view (REQ-TRN-014)', async ({
    page,
  }) => {
    await page.goto(VIDEO);
    await toggle(page, true);
    const frame = await playerFrame(page);
    // Nothing is shaded before it plays.
    await expect(panel(page).locator('li[aria-current="true"]')).toHaveCount(0);
    // Times as people read them: m:ss, and h:mm:ss from an hour.
    const times = panel(page).locator('li button');
    await expect(times).toHaveText([
      '0:00',
      '0:05',
      '0:10',
      '1:05',
      '10:00',
      '30:00',
      '59:59',
      '1:02:05',
    ]);

    await page.getByRole('button', { name: 'Play from 0:05' }).click();
    // Sent once the player said it was ready: a seek to 5.2 s, then play.
    await expect
      .poll(async () =>
        (await received(frame))
          .filter((m) => m.method === 'setCurrentTime' || m.method === 'play')
          .map((m) => (m.method === 'play' ? 'play' : `seek ${m.value}`)),
      )
      .toEqual(['seek 5.2', 'play']);
    await expect(paragraph(page, '0:05')).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(panel(page).locator('li[aria-current="true"]')).toHaveCount(1);

    // As it plays on, the last paragraph started is shaded.
    await emitTime(frame, 11);
    await expect(paragraph(page, '0:10')).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(paragraph(page, '0:05')).not.toHaveAttribute(
      'aria-current',
      'true',
    );

    // Far on, the box scrolls to keep it in view.
    await emitTime(frame, 3599.5);
    const current = paragraph(page, '59:59');
    await expect(current).toHaveAttribute('aria-current', 'true');
    const scroller = panel(page).locator('[data-slot="scroll-box"]');
    await expect(async () => {
      const [c, sb] = [await box(current), await box(scroller)];
      expect(c.y).toBeGreaterThanOrEqual(sb.y - 1);
      expect(c.y).toBeLessThan(sb.y + sb.height);
    }).toPass();
  });

  test('the story’s player may be started by a paragraph’s time before anyone touches it, yet never plays on its own (REQ-TRN-014, REQ-BRW-030)', async ({
    page,
  }) => {
    await page.goto(VIDEO);
    const player = page.locator('[data-player] iframe');
    await expect(player).toBeVisible();
    // Without autoplay delegated, a browser may refuse Player.js's `play` into the frame.
    const allow = (await player.getAttribute('allow')) ?? '';
    expect(allow.split(';').map((p) => p.trim())).toContain('autoplay');
    // Told not to start by itself: autoplay and preload off.
    const src = new URL((await player.getAttribute('src')) ?? '');
    expect(src.searchParams.get('autoplay')).toBe('false');
    expect(src.searchParams.get('preload')).toBe('false');
    const frame = await playerFrame(page);
    expect((await received(frame)).filter((m) => m.method === 'play')).toEqual(
      [],
    );
  });

  test('a time pressed before the player was ready is forgotten when the person leaves: Back loads the player again, and it does not play (REQ-TRN-014, REQ-BRW-030)', async ({
    page,
  }) => {
    // Codex, #455 round 2: the press waited for `ready`, and the next frame's `ready` played it.
    // The first frame loads a player that never says `ready`; later ones are the stub's own.
    let first = true;
    await page.route('**/embed/1/8888*', (route) => {
      if (!first) return route.fallback();
      first = false;
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><title>Silent player</title><body></body>',
      });
    });
    await page.goto(VIDEO);
    await toggle(page, true);
    await expect(page.locator('[data-player] iframe')).toBeVisible();
    await expect.poll(() => first).toBe(false);
    await page.getByRole('button', { name: 'Play from 0:05' }).click();

    await page.getByRole('link', { name: 'He Is Real Today, home' }).click();
    await expect(page).toHaveURL(/\/$/);
    await page.goBack({ waitUntil: 'commit' });
    await expect(page).toHaveURL(new RegExp(`${VIDEO}$`));
    const frame = await playerFrame(page);
    // The new player said `ready` and was subscribed to its time: anything pending was sent by now.
    await expect
      .poll(async () =>
        (await received(frame)).some(
          (m) =>
            m.method === 'addEventListener' &&
            (m as { value?: unknown }).value === 'timeupdate',
        ),
      )
      .toBe(true);
    expect(
      (await received(frame)).filter(
        (m) => m.method === 'play' || m.method === 'setCurrentTime',
      ),
    ).toEqual([]);
  });

  test('the transcript is in the page’s HTML while closed; a story without one has no button (REQ-TRN-014)', async ({
    page,
    request,
  }) => {
    const html = await (await request.get(VIDEO)).text();
    expect(html).toContain('The first paragraph starts at the very beginning.');
    expect(html).toContain(
      'The last paragraph, after an hour and two minutes.',
    );
    expect(html).toContain('1:02:05');

    await page.goto('/stories/transcript-audio');
    await expect(transcriptButton(page)).toBeVisible();
    await toggle(page, true);
    await expect(page.getByText('Its second paragraph.')).toBeVisible();

    await page.goto('/stories/video-story');
    await expect(page.getByRole('button', { name: 'Share' })).toBeVisible();
    await expect(transcriptButton(page)).toHaveCount(0);
    await expect(panel(page)).toHaveCount(0);
  });
  test('the transcript starts with a line saying it was made automatically: “from the video” for a video story, “from the recording” for an audio story (REQ-TRN-020)', async ({
    page,
    request,
  }) => {
    const fromVideo =
      'Made automatically from the video. It may contain mistakes.';
    const fromRecording =
      'Made automatically from the recording. It may contain mistakes.';
    expect(await (await request.get(VIDEO)).text()).toContain(fromVideo);

    await page.goto(VIDEO);
    await toggle(page, true);
    const note = panel(page).getByText(fromVideo, { exact: true });
    await expect(note).toBeVisible();
    // Above the paragraphs.
    const first = await box(paragraph(page, '0:00'));
    const n = await box(note);
    expect(n.y + n.height).toBeLessThanOrEqual(first.y);
    await expect(panel(page).getByText(fromRecording)).toHaveCount(0);

    await page.goto('/stories/transcript-audio');
    await toggle(page, true);
    await expect(
      panel(page).getByText(fromRecording, { exact: true }),
    ).toBeVisible();
    await expect(panel(page).getByText(fromVideo)).toHaveCount(0);
  });
});

test.describe('on the moderators’ review page', () => {
  const REVIEW = `${WEB_SIGNED_IN_URL}/moderation`;
  const decisions = (page: Page) => page.locator('[data-decisions]');
  const open = async (page: Page, story: string) => {
    await page.addInitScript(
      (s) => window.localStorage.setItem('e2e-session', s),
      `moderator-${randomUUID()}`,
    );
    await page.goto(`${REVIEW}/${story}`);
    await expect(page.locator('[data-history-entry]').first()).toBeVisible();
  };

  test('the same Transcript button opens the panel beside the player on wide screens and under it on phones, clear of the decisions (REQ-TRN-024)', async ({
    page,
  }, info) => {
    await open(page, 'mod_video');
    const button = transcriptButton(page);
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(panel(page)).toBeHidden();
    await expectNoHorizontalOverflow(page);

    await toggle(page, true);
    const player = await box(page.locator('[data-player]'));
    const opened = await box(panel(page));
    if ((page.viewportSize()?.width ?? 0) >= WIDE) {
      expect(opened.x).toBeGreaterThanOrEqual(player.x + player.width);
      expect(Math.abs(opened.y - player.y)).toBeLessThan(2);
      expect(Math.abs(opened.height - player.height)).toBeLessThan(2);
    } else {
      const row = await box(button);
      expect(opened.y).toBeGreaterThanOrEqual(row.y + row.height);
      expect(row.y).toBeGreaterThanOrEqual(player.y + player.height);
    }
    const below = await box(decisions(page));
    expect(below.y).toBeGreaterThanOrEqual(opened.y + opened.height);
    await expectNoHorizontalOverflow(page);
    await expectAllTargets(page);
    await shots(page, info.project.name, 'light', 'review-transcript', {
      signedIn: true,
    });
  });

  test.describe('behaviour', () => {
    // eslint-disable-next-line no-empty-pattern
    test.beforeEach(({}, info) => {
      test.skip(
        !BEHAVIOUR_DEVICES.includes(info.project.name),
        'behaviour devices',
      );
    });

    test('from the keyboard: it opens, a time starts the player there, and closing returns to the button (REQ-TRN-024)', async ({
      page,
    }) => {
      await open(page, 'mod_video');
      const frame = await playerFrame(page, '/embed/1/3f1c');
      await transcriptButton(page).focus();
      await page.keyboard.press('Enter');
      await expect(panel(page)).toBeVisible();
      await expect(
        panel(page).getByText(
          'Made automatically from the video. It may contain mistakes.',
        ),
      ).toBeVisible();
      await page.keyboard.press('Tab');
      const close = page.getByRole('button', { name: 'Close the transcript' });
      await expect(close).toBeFocused();

      await page.getByRole('button', { name: 'Play from 0:05' }).focus();
      await page.keyboard.press('Enter');
      await expect
        .poll(async () =>
          (await received(frame))
            .filter((m) => m.method === 'setCurrentTime' || m.method === 'play')
            .map((m) => (m.method === 'play' ? 'play' : `seek ${m.value}`)),
        )
        .toEqual(['seek 5.2', 'play']);
      await expect(paragraph(page, '0:05')).toHaveAttribute(
        'aria-current',
        'true',
      );

      await close.focus();
      await page.keyboard.press('Enter');
      await expect(panel(page)).toBeHidden();
      await expect(transcriptButton(page)).toBeFocused();
    });

    test('after a decision the page reads the story again with a new player link, and the times still start the player and shade the paragraph (REQ-TRN-024)', async ({
      page,
    }) => {
      await open(page, 'mod_video');
      await toggle(page, true);
      const player = page.locator('[data-player] iframe');
      const first = await player.getAttribute('src');
      await playerFrame(page, '/embed/1/3f1c');
      await page.getByRole('button', { name: 'Play from 0:00' }).click();
      await expect(paragraph(page, '0:00')).toHaveAttribute(
        'aria-current',
        'true',
      );

      await decisions(page).getByRole('button', { name: 'Approve' }).click();
      await expect(page.locator('[data-review-status]')).toHaveText(
        'Published',
      );
      await expect(player).not.toHaveAttribute('src', first ?? '');
      const next = new URL((await player.getAttribute('src')) ?? '');
      await playerFrame(page, next.search);
      await page.getByRole('button', { name: 'Play from 1:05' }).click();
      await expect(paragraph(page, '1:05')).toHaveAttribute(
        'aria-current',
        'true',
      );
    });

    test('with no transcript there is no button; one arriving while the page is open shows on a reload and never says the story changed (REQ-TRN-024)', async ({
      page,
    }) => {
      let arrived = false;
      let reads = 0;
      await page.route('**/v1/moderation/stories/mod_video', async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const response = await route.fetch({
          headers: { ...route.request().headers(), 'if-none-match': '' },
        });
        const json = await response.json();
        reads += 1;
        return route.fulfill({
          response,
          json: arrived ? json : { ...json, transcript: null },
        });
      });
      await open(page, 'mod_video');
      await expect(page.locator('[data-player]')).toBeVisible();
      await expect(transcriptButton(page)).toHaveCount(0);
      await expect(panel(page)).toHaveCount(0);

      arrived = true;
      const before = reads;
      const checked = page.waitForResponse('**/stories/mod_video');
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await (await checked).finished();
      expect(reads).toBeGreaterThan(before);
      await expect(page.locator('[data-review-stale]')).toHaveCount(0);
      await expect(transcriptButton(page)).toHaveCount(0);
      await expect(
        decisions(page).getByRole('button', { name: 'Approve' }),
      ).toBeEnabled();

      await page.reload();
      await expect(transcriptButton(page)).toBeVisible();
    });
  });
});
