import { expect, test } from '@playwright/test';
import { BEHAVIOUR_DEVICES } from './devices';
import {
  expectAllTargets,
  expectNoHorizontalOverflow,
  expectNotFoundPage,
  expectTarget,
  shots,
} from './helpers';

/** A reference under an error: a UUID v7. */
const UUID_V7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Responsive everywhere (Joel, 0.9): the long story, the media stories, the 404 and error pages
// on every device in the matrix and in both colour schemes (no horizontal scrolling, the key
// elements visible, 44 px targets, screenshots on 4 sizes), then the theme toggle on one phone
// and one desktop. Home and the long-words story are in pages.e2e.ts.

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} scheme`, () => {
    test.use({ colorScheme: scheme });

    test('long story: a preview with Continue reading, expanded in place (REQ-BRW-039)', async ({
      page,
      request,
    }, info) => {
      // The full text is in the server-rendered HTML (search engines), not fetched on expand.
      const html = await (await request.get('/stories/long-story')).text();
      expect(html).toContain('The last sentence of the long test story.');

      await page.goto('/stories/long-story');
      const button = page.getByRole('button', { name: 'Continue reading' });
      await expectTarget(page, button);
      await expect(button).toHaveAttribute('aria-expanded', 'false');
      const text = page.locator(
        `#${await button.getAttribute('aria-controls')}`,
      );
      await expect(text).toBeVisible();
      await expect(text.getByText(/where the preview stops/)).toBeVisible();
      const last = page.getByText('The last sentence of the long test story.');
      await expect(last).toBeHidden();
      await expectNoHorizontalOverflow(page);
      await shots(page, info.project.name, scheme, 'long-story');

      // Expanding keeps everything above the button where it was (in the document; clicking
      // may scroll the page to the button).
      const heading = page.getByRole('heading', { level: 1 });
      const top = () =>
        heading.evaluate(
          (el) => el.getBoundingClientRect().top + window.scrollY,
        );
      const headingTop = await top();
      await button.click();
      await expect(
        page.getByRole('button', { name: 'Show less' }),
      ).toHaveAttribute('aria-expanded', 'true');
      await expect(last).toBeVisible();
      await expect(
        page.getByRole('button', { name: 'Show less' }),
      ).toBeFocused();
      expect(await top()).toBe(headingTop);
      await expectNoHorizontalOverflow(page);
      await shots(page, info.project.name, scheme, 'long-story-expanded');

      const less = page.getByRole('button', { name: 'Show less' });
      await expectTarget(page, less);
      await less.click();
      await expect(last).toBeHidden();
      const again = page.getByRole('button', { name: 'Continue reading' });
      await expect(again).toBeFocused();
      await expect(again).toBeInViewport();
    });

    test('video, audio and image stories: signed media fits without autoplay (D52)', async ({
      page,
    }, info) => {
      for (const [slug, title] of [
        ['video-story', 'Video: Test story: a tall video'],
        ['audio-story', 'Audio: Test story: audio'],
      ] as const) {
        await page.goto(`/stories/${slug}`);
        const player = page.locator(`iframe[title="${title}"]`);
        await expect(player).toBeVisible();
        const src = new URL((await player.getAttribute('src')) ?? '');
        expect(src.searchParams.get('token')).toBe('stub');
        expect(src.searchParams.get('autoplay')).toBe('false');
        expect(await player.getAttribute('allow')).not.toContain('autoplay');
        await expect(
          page.frameLocator(`iframe[title="${title}"]`).getByRole('button', {
            name: 'Play',
          }),
        ).toBeVisible();
        const box = await player.boundingBox();
        const viewport = page.viewportSize();
        // A tall video stays within the screen's height (75svh) and the page's width.
        expect(box?.height ?? 0).toBeLessThanOrEqual(viewport?.height ?? 0);
        expect(box?.width ?? 0).toBeLessThanOrEqual(viewport?.width ?? 0);
        await expectNoHorizontalOverflow(page);
        await shots(page, info.project.name, scheme, slug);
      }

      await page.goto('/stories/image-story');
      const image = page.getByRole('img', {
        name: 'A photo shared with this story',
      });
      await expect(image).toBeVisible();
      expect(
        await image.evaluate((i: HTMLImageElement) => i.naturalWidth),
      ).toBe(1600);
      await expectNoHorizontalOverflow(page);
      await shots(page, info.project.name, scheme, 'image-story');
    });

    test('unknown story: the 404 page (REQ-BRW-041)', async ({
      page,
    }, info) => {
      await page.goto('/stories/no-such-story');
      await expectNotFoundPage(page);
      await expectNoHorizontalOverflow(page);
      await expectAllTargets(page);
      await shots(page, info.project.name, scheme, '404');
    });

    test('api-public-read down: the story page’s message', async ({
      page,
    }, info) => {
      await page.goto('/stories/down');
      await expect(
        page.getByRole('heading', { name: 'Something went wrong' }),
      ).toBeVisible();
      await expectTarget(page, page.getByRole('link', { name: 'Try again' }));
      // Its reference line, Copy button included in the targets below.
      await expect(page.locator('main [data-reference-value]')).toHaveText(
        UUID_V7,
      );
      await expectNoHorizontalOverflow(page);
      await expectAllTargets(page);
      await shots(page, info.project.name, scheme, 'error');
    });

    test('the database restarting: the story page’s message', async ({
      page,
    }, info) => {
      await page.goto('/stories/restarting');
      await expect(
        page.getByRole('heading', {
          name: 'Our compute is currently restarting',
        }),
      ).toBeVisible();
      await expect(page.locator('main [data-reference-value]')).toHaveText(
        UUID_V7,
      );
      await expectNoHorizontalOverflow(page);
      await expectAllTargets(page);
      await shots(page, info.project.name, scheme, 'restarting');
    });
  });
}

test.describe('theme', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'the toggle is checked on one phone and one desktop',
    );
  });

  test('the theme toggle cycles light → dark → system and is remembered on reload (REQ-LOOK-036)', async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/');
    const toggle = page.getByRole('button', { name: /theme/i });
    const html = page.locator('html');
    await expect(toggle).toHaveAttribute('data-theme-choice', 'system');

    await toggle.click(); // → light
    await expect(toggle).toHaveAttribute('data-theme-choice', 'light');
    await toggle.click(); // → dark
    await expect(html).toHaveClass(/\bdark\b/);

    await page.reload();
    await expect(html).toHaveClass(/\bdark\b/); // set before paint, from localStorage
    await expect(toggle).toHaveAttribute('data-theme-choice', 'dark');

    await toggle.click(); // → system (the device is light)
    await expect(html).not.toHaveClass(/\bdark\b/);
  });

  test('blocked storage (the localStorage getter throws) still renders the site and the toggle', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        get() {
          throw new DOMException('The operation is insecure.', 'SecurityError');
        },
      });
    });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/');
    await expect(
      page.getByRole('heading', { level: 1, name: /Is God Real\?/ }),
    ).toBeVisible();
    await expect(page.locator('html')).toHaveClass(/\bdark\b/); // the device's setting
    const toggle = page.getByRole('button', { name: /theme/i });
    await expect(toggle).toHaveAttribute('data-theme-choice', 'system');
    await toggle.click(); // → light, for this page only
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
  });
});
