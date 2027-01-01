import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './policy-watch';
import { BEHAVIOUR_DEVICES } from './devices';
import { WEB_DOWN_URL } from './servers';
import { TRY_AGAIN_LATER } from '../src/lib/try-again-later';
import {
  expectAllTargets,
  expectNoHorizontalOverflow,
  expectTarget,
  shots,
} from './helpers';

// M1 step 6b-2: the static pages on every device in the matrix and in both colour schemes,
// the site footer, keyboard use of the FAQ accordion, and robots.txt and the sitemap while
// indexing is off (no INDEXING=allow, as in dev; playwright.config.ts).

const PAGES = [
  {
    path: '/about',
    h1: 'The heart behind He Is Real',
    cta: 'Get ready to share',
  },
  {
    path: '/greatest-story',
    h1: 'The Greatest Story Ever Told',
    cta: 'Explore next steps',
  },
  { path: '/get-ready', h1: 'Get ready to share', cta: 'Share your story' },
  { path: '/next-steps', h1: 'Next steps', cta: 'Send us a message' },
  { path: '/faqs', h1: 'Frequently asked questions', cta: 'Get in touch' },
  { path: '/contact', h1: 'Get in touch', cta: 'Email info@heisreal.today' },
  { path: '/privacy', h1: 'Privacy notice' },
  { path: '/terms', h1: 'Terms of use' },
  { path: '/testimony-consent', h1: 'Testimony consent' },
  {
    path: '/social-media-sharing-consent',
    h1: 'Social media sharing consent',
  },
  { path: '/accessibility', h1: 'Accessibility' },
] as const;

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} scheme`, () => {
    test.use({ colorScheme: scheme });

    for (const p of PAGES) {
      test(`${p.path}: fits, with its landmarks, heading and targets`, async ({
        page,
      }, info) => {
        const response = await page.goto(p.path);
        expect(response?.status()).toBe(200);
        expect(response?.headers()['x-robots-tag']).toBe('noindex, nofollow');
        await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
          'href',
          new RegExp(`${p.path}$`),
        );

        await expect(page.getByRole('banner')).toHaveCount(1);
        await expect(page.getByRole('main')).toHaveCount(1);
        await expect(page.getByRole('contentinfo')).toHaveCount(1);
        await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(p.h1);

        await expectNoHorizontalOverflow(page);
        if ('cta' in p) {
          await expectTarget(
            page,
            page.getByRole('main').getByRole('link', { name: p.cta }).first(),
          );
        }
        await expectAllTargets(page);
        const footer = page.getByRole('contentinfo');
        await expectTarget(
          page,
          footer.getByRole('link', { name: 'Privacy notice' }),
        );
        await expectTarget(page, footer.getByRole('link', { name: 'Terms' }));
        await expectTarget(
          page,
          footer.getByRole('link', { name: 'Accessibility' }),
        );
        await expectTarget(
          page,
          footer.getByRole('link', { name: 'How we use cookies' }),
        );
        await page.evaluate(() => window.scrollTo(0, 0));
        await shots(page, info.project.name, scheme, p.path.slice(1));
      });
    }

    test('Get ready: the opened guidelines fit too', async ({ page }, info) => {
      await page.goto('/get-ready');
      for (const summary of await page.locator('main summary').all()) {
        await summary.click();
      }
      await expect(
        page.getByText('Take your time.', { exact: true }),
      ).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await expectAllTargets(page);
      await page.evaluate(() => window.scrollTo(0, 0));
      await shots(page, info.project.name, scheme, 'get-ready-open');
    });

    test('FAQs: an opened answer fits too', async ({ page }, info) => {
      await page.goto('/faqs');
      for (const button of await page
        .getByRole('main')
        .getByRole('button')
        .all()) {
        await button.click();
      }
      await expect(
        page.getByText(/real stories from real people/),
      ).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await page.evaluate(() => window.scrollTo(0, 0));
      await shots(page, info.project.name, scheme, 'faqs-open');
    });
  });
}

// What doesn't depend on the screen: one phone and one desktop.
test.describe('behaviour', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => {
    test.skip(
      !BEHAVIOUR_DEVICES.includes(info.project.name),
      'checked on one phone and one desktop',
    );
  });

  test('FAQ accordion works from the keyboard', async ({ page }) => {
    await page.goto('/faqs');
    const first = page.getByRole('button', {
      name: 'What kind of stories can I submit?',
    });
    const answer = page.getByText(/It doesn’t have to be dramatic/);
    await expect(first).toHaveAttribute('aria-expanded', 'false');
    await expect(answer).toBeHidden();

    await first.focus();
    await page.keyboard.press('Enter');
    await expect(first).toHaveAttribute('aria-expanded', 'true');
    await expect(answer).toBeVisible();
    await page.keyboard.press('Space');
    await expect(first).toHaveAttribute('aria-expanded', 'false');

    // Tab skips the collapsed answer and lands on the next question.
    await page.keyboard.press('Tab');
    await expect(
      page.getByRole('button', { name: 'Can I submit anonymously?' }),
    ).toBeFocused();
  });

  test('icons are the site’s line icons in the brand colour, never emoji (REQ-LOOK-050)', async ({
    page,
  }) => {
    for (const [path, icons] of [
      ['/about', ['globe', 'handshake', 'heart']],
      ['/next-steps', ['graduation-cap', 'church', 'message']],
    ] as const) {
      await page.goto(path);
      const drawn = page.locator('main svg[data-icon]');
      await expect(drawn).toHaveCount(icons.length);
      for (const [i, name] of icons.entries()) {
        const icon = drawn.nth(i);
        await expect(icon).toHaveAttribute('data-icon', name);
        await expect(icon).toHaveAttribute('aria-hidden', 'true');
        await expect(icon).toBeVisible();
        // Drawn in the theme's brand colour: its stroke is what `var(--brand)` resolves to.
        const [stroke, brand] = await icon.evaluate((el) => {
          const probe = document.createElement('span');
          probe.style.color = 'var(--brand)';
          el.parentElement?.append(probe);
          const colours = [
            getComputedStyle(el).stroke,
            getComputedStyle(probe).color,
          ];
          probe.remove();
          return colours;
        });
        expect(stroke).toBe(brand);
      }
    }
    // No emoji anywhere in the words of the site's own pages (© is typography).
    for (const path of [
      '/about',
      '/next-steps',
      '/get-ready',
      '/greatest-story',
      '/faqs',
      '/contact',
    ]) {
      await page.goto(path);
      const text = await page.locator('body').innerText();
      expect(
        text.match(/(?![©®™])\p{Extended_Pictographic}/gu),
        path,
      ).toBeNull();
    }
  });

  test('the icons’ licence ships with the site, whole (REQ-LOOK-050)', async ({
    request,
  }) => {
    // The minifier drops comments, so Lucide's notices travel as a public file (web:prune).
    const response = await request.get('/third-party-licences.txt');
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toMatch(/^text\/plain/);
    const licence = readFileSync(
      join(__dirname, '../../../libs/web-ui/src/icon.LICENSE'),
      'utf8',
    ).trimEnd();
    expect(await response.text()).toContain(licence);
  });

  test('Get ready: the latest guidelines open by subject, and the highlighted themes and latest questions show (REQ-BRW-095, REQ-BRW-096, REQ-BRW-097)', async ({
    page,
  }) => {
    await page.goto('/get-ready');
    const tip = page.getByText('Face a window');
    await expect(tip).toBeHidden();
    await page.getByText('Lighting', { exact: true }).click();
    await expect(tip).toBeVisible();
    // The stub's highlighted themes, by category, and none of the others.
    await expect(page.locator('[data-starter-topics] li')).toHaveText([
      'Gratitude',
      'Hope',
      'A',
      'Addiction',
      'Depression',
      'Healing',
      'Illness',
      'Loneliness',
      'Loss',
      'Parenting',
      'Relationships',
    ]);
    const questions = page.getByRole('main').locator('ol > li');
    await expect(questions).toHaveCount(6);
    // Only the latest version, 1, has this one.
    await expect(questions.last()).toHaveText(
      'Who would you like to tell first?',
    );
    await expect(
      page.getByText(
        'Practical tips on recording a testimony with clarity and authenticity.',
      ),
    ).toBeVisible();
    await expect(page.locator('main audio')).toHaveCount(0);
    await expect(page.getByText(/coming soon/i)).toHaveCount(0);
  });

  test('Get ready: while the guides can’t be read, it says so and keeps the quick tips (REQ-BRW-055)', async ({
    page,
  }) => {
    await page.goto(`${WEB_DOWN_URL}/get-ready`);
    const problem = page.locator('[data-guides-problem]');
    await expect(problem).toContainText(TRY_AGAIN_LATER);
    await expect(
      page.getByRole('heading', { name: 'Quick tips' }),
    ).toBeVisible();
  });

  test('Contact collects nothing (REQ-CON-037)', async ({ page }) => {
    await page.goto('/contact');
    await expect(
      page.locator('main form, main input, main textarea, main select'),
    ).toHaveCount(0);
  });

  test('structured data: the organisation and website on every page, the FAQs as an FAQPage', async ({
    page,
  }) => {
    await page.goto('/faqs');
    const data = await page
      .locator('script[type="application/ld+json"]')
      .evaluateAll((els) => els.map((e) => JSON.parse(e.textContent ?? '{}')));
    const types = data.flatMap((d) =>
      d['@graph']
        ? d['@graph'].map((g: { '@type': string }) => g['@type'])
        : [d['@type']],
    );
    expect(types).toEqual(
      expect.arrayContaining(['Organization', 'WebSite', 'FAQPage']),
    );
    const faq = data.find((d) => d['@type'] === 'FAQPage');
    const questions = faq.mainEntity.map((q: { name: string }) => q.name);
    expect(questions).toContain('What proof is there that God exists?');
    // The page and its structured data say what the consent model says: socials are a choice.
    const where = faq.mainEntity.find(
      (q: { name: string }) => q.name === 'Where will my story appear?',
    );
    expect(where.acceptedAnswer.text).toMatch(/only if you say yes/);
    expect(questions).toHaveLength(
      await page.getByRole('main').getByRole('button').count(),
    );
  });

  test('the footer’s cookie notice leads to the cookie list (REQ-CON-035)', async ({
    page,
  }) => {
    await page.goto('/about');
    await page
      .getByRole('contentinfo')
      .getByRole('link', { name: 'How we use cookies' })
      .click();
    await expect(page).toHaveURL(/\/privacy#cookies$/);
    // The policy's "## Cookies and storage {#cookies}" heading, then its table.
    await expect(
      page.getByRole('heading', { name: 'Cookies and storage' }),
    ).toHaveAttribute('id', 'cookies');
    await expect(page.locator('#cookies')).toBeInViewport();
    await expect(
      page
        .getByRole('table', { name: 'Cookies and storage' })
        .getByRole('rowheader'),
    ).toContainText([
      'theme',
      '__client_uat',
      '__session',
      '__clerk_environment',
      'heisreal:device-hearts',
      '__cf_bm, _cfuvid',
      'bunny_stream_settings_…',
      '__clerk_db_jwt',
    ]);
  });

  test('the footer leads to the Accessibility page: the standard, the known gaps and how to tell us, through Contact (REQ-LOOK-052)', async ({
    page,
  }) => {
    await page.goto('/about');
    await page
      .getByRole('contentinfo')
      .getByRole('link', { name: 'Accessibility' })
      .click();
    await expect(page).toHaveURL(/\/accessibility$/);
    const main = page.getByRole('main');
    await expect(main).toContainText('WCAG) 2.2 at level AA');
    await expect(main.getByRole('heading', { level: 3 })).toHaveText([
      'Captions and transcripts',
      'Descriptions of pictures',
      'Parts made by other companies',
    ]);
    await expect(main).toContainText('A photo shared with this story');
    for (const company of ['Bunny', 'Clerk', 'Stripe'])
      await expect(main).toContainText(company);
    await main.getByRole('link', { name: 'Contact page' }).click();
    await expect(page).toHaveURL(/\/contact$/);
  });

  test('Contact’s email button writes to the right address (REQ-CON-037)', async ({
    page,
  }) => {
    await page.goto('/contact');
    await expect(
      page.getByRole('main').getByRole('link', {
        name: 'Email info@heisreal.today',
      }),
    ).toHaveAttribute('href', 'mailto:info@heisreal.today');
  });

  test('the terms of use end with an email link for questions (REQ-CON-059)', async ({
    page,
  }) => {
    await page.goto('/terms');
    const questions = page
      .getByRole('main')
      .getByText('Questions: info@heisreal.today.', { exact: true });
    await expect(
      questions.getByRole('link', { name: 'info@heisreal.today' }),
    ).toHaveAttribute('href', 'mailto:info@heisreal.today');
  });

  test('the privacy notice ends with an email link for questions (REQ-CON-060)', async ({
    page,
  }) => {
    await page.goto('/privacy');
    const questions = page
      .getByRole('main')
      .getByText('Email us at info@heisreal.today.', { exact: true });
    await expect(
      questions.getByRole('link', { name: 'info@heisreal.today' }),
    ).toHaveAttribute('href', 'mailto:info@heisreal.today');
  });

  test('the testimony consent and the privacy notice say AI may check a story before its review, and neither says who reviews it (REQ-CON-006)', async ({
    page,
  }) => {
    const main = page.getByRole('main');
    for (const path of ['/testimony-consent', '/privacy']) {
      await page.goto(path);
      await expect(main).toContainText(
        'We may use automated tools, including AI, to check a story against our sharing principles and submission criteria before it’s reviewed. The check gives each story numbers that are used in its review.',
      );
      await expect(main).not.toContainText('moderators review it');
      await expect(main).not.toContainText('our team reviews');
    }
    await expect(main).toContainText(
      'once you submit it, our moderators can see it too.',
    );
    await page.goto('/testimony-consent');
    await expect(main).toContainText(
      'to make a transcript and captions of a recording, or a short summary to help our moderators and readers',
    );
    await expect(main).toContainText(
      'We keep your story in our database for review, and once it’s approved we publish it on heisreal.today.',
    );
  });

  test('the privacy notice names the two companies that get a story’s words for the AI check, and what protects the transfer (REQ-CON-063)', async ({
    page,
  }) => {
    await page.goto('/privacy');
    const main = page.getByRole('main');
    await expect(main).toContainText(
      'OpenRouter and TypeSafe AI, both United States companies: the AI check of stories.',
    );
    await expect(main).toContainText(
      'We send the story’s title, the names of its themes, and its written text or transcript.',
    );
    await expect(main).toContainText(
      'For the AI check, that protection is standard contractual clauses and the UK Addendum to them, in our agreement with OpenRouter.',
    );
  });

  test('the footer links the site’s pages', async ({ page }) => {
    await page.goto('/about');
    const nav = page.getByRole('navigation', { name: 'Footer' });
    await nav.getByRole('link', { name: 'FAQs' }).click();
    await expect(page).toHaveURL(/\/faqs$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Frequently asked questions',
    );
  });

  test('dev isn’t indexed: robots.txt turns crawlers away and there is no sitemap (REQ-DEVS-002)', async ({
    request,
  }) => {
    const robots = await request.get('/robots.txt');
    expect(robots.status()).toBe(200);
    const text = await robots.text();
    expect(text).toMatch(/User-Agent: \*\s+Disallow: \//i);
    expect(text).not.toMatch(/sitemap/i);

    const sitemap = await request.get('/sitemap.xml');
    expect(sitemap.status()).toBe(404);
    expect(sitemap.headers()['x-robots-tag']).toBe('noindex, nofollow');
  });
});
