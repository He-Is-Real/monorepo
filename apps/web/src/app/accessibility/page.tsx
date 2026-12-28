import { cacheLife } from 'next/cache';
import { Card, Heading, Text } from '@heisreal/web-ui';
import { NarrowColumn, PageHeader } from '@/components/page/page-header';
import { TextLink } from '@/components/page/text-link';
import { cachedPage, type PageCacheLife } from '@/lib/page-cache';
import { pageMetadata } from '@/lib/seo';

/** Per request: URLs come from SITE_URL (seo.ts). */
export function generateMetadata() {
  return pageMetadata({
    title: 'Accessibility',
    description:
      'The accessibility standard He Is Real Today aims for, the parts that don’t meet it yet, and how to tell us about a problem.',
    path: '/accessibility',
  });
}

/**
 * The accessibility statement (WC4, REQ-LOOK-052): the standard the site aims for (WC2,
 * REQ-LOOK-051), the gaps the owner knows of (WC3 keeps the fixed picture text), and how to
 * report a problem. A gap closes by editing this list; the rule names no gaps (WC2).
 */
const GAPS = [
  {
    title: 'Captions and transcripts',
    text: 'Video and audio stories have captions and a written transcript. We make them automatically, so they can contain mistakes, such as a misheard word or name. A few stories have neither, for example when nobody speaks in the recording. Our own videos on the About and Next steps pages have no written transcript, and the Next steps video has no captions yet.',
  },
  {
    title: 'Descriptions of pictures',
    text: 'Every picture shared with a story is described the same way, as “A photo shared with this story”, whatever it shows. Many screen readers can describe a picture themselves.',
  },
  {
    title: 'Parts made by other companies',
    text: 'A few parts of the site come from other companies, and we can’t change how they work: the video player (Bunny), the sign-in (Clerk) and the Donate button (Stripe).',
  },
];

function AccessibilityContent() {
  return (
    <main id="main" className="flex-1 py-12 sm:py-20">
      <NarrowColumn>
        <PageHeader
          eyebrow="For everyone"
          title="Accessibility"
          lead="We want everyone to be able to read, watch and listen to the stories on He Is Real Today."
        />

        <section aria-labelledby="standard" className="mb-14">
          <Heading level={2} id="standard" className="mb-4">
            The standard we aim for
          </Heading>
          <Text>
            Every page aims to meet the Web Content Accessibility Guidelines
            (WCAG) 2.2 at level AA, in light and dark, whether you’re visiting,
            signed in or part of our team. An automatic check tests the pages
            against it every time we change the site.
          </Text>
        </section>

        <section aria-labelledby="gaps" className="mb-14">
          <Heading level={2} id="gaps" className="mb-5">
            What doesn’t meet it yet
          </Heading>
          <ul className="flex flex-col gap-4">
            {GAPS.map((g) => (
              <li key={g.title}>
                <Card className="p-6">
                  <Heading level={3} className="mb-2">
                    {g.title}
                  </Heading>
                  <Text tone="quiet">{g.text}</Text>
                </Card>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="tell-us">
          <Heading level={2} id="tell-us" className="mb-4">
            Tell us about a problem
          </Heading>
          <Text>
            If something on the site is hard to use, or doesn’t work with the
            way you browse, please tell us through our{' '}
            <TextLink href="/contact" touch>
              Contact page
            </TextLink>
            . A real person will read your message.
          </Text>
        </section>
      </NarrowColumn>
    </main>
  );
}

/** Per request, or this page's saved copy (page-cache.config.ts). */
export default function AccessibilityPage() {
  return cachedPage('/accessibility', savedPage, () => (
    <AccessibilityContent />
  ));
}

async function savedPage(life: PageCacheLife) {
  'use cache';
  cacheLife(life);
  return <AccessibilityContent />;
}
