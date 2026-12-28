import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { StoryTakeDown } from '@/components/moderation/story-take-down';
import { ErrorReference } from '@/components/errors/error-reference';
import { TryAgainLink } from '@/components/errors/try-again-link';
import { RestartingMessage } from '@/components/restarting/restarting-message';
import { StoryView } from '@/components/stories/story-view';
import { getRelatedStories, type StorySummary } from '@/lib/browse';
import {
  getPublicStory,
  type PublicStory,
  StoriesUnavailableError,
} from '@/lib/public-stories';
import { apiAdminUrl } from '@/lib/config';
import { logStoriesUnavailable } from '@/lib/log';
import { jsonLdScript, pageMetadata } from '@/lib/seo';
import { storyStart } from '@/lib/story-preview';
import { Heading, Text } from '@heisreal/web-ui';
import { TextLink } from '@/components/page/text-link';

type Props = { params: Promise<{ slug: string }> };

async function related(slug: string): Promise<StorySummary[]> {
  try {
    const result = await getRelatedStories(slug);
    return result.kind === 'stories' ? result.stories : [];
  } catch (err) {
    if (err instanceof StoriesUnavailableError) return []; // the story still shows
    throw err;
  }
}

/** schema.org Article for search engines (the text is the person's own, already public here). */
function articleJsonLd(story: PublicStory) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: story.title,
    description: storyStart(story.body),
    datePublished: story.publishedAt,
    ...(story.bylineName
      ? { author: { '@type': 'Person', name: story.bylineName } }
      : {}),
    keywords: story.themes.map((t) => t.name).join(', ') || undefined,
    inLanguage: 'en-GB',
  };
}

/**
 * When api-public-read can't be reached: a calm message in the page the server sends, so
 * visitors without JavaScript get it too, like browse's (Joel, 2026-10-25). Only "Something went
 * wrong. Please try again later." (Joel, 2026-11-09). The page answers
 * 200, as browse does (Next.js can't send a page with a 5xx), and isn't indexed
 * (generateMetadata). "Try again" is a link to the same page, made again in place with JavaScript.
 */
function StoryUnavailable({ slug }: { slug: string }) {
  return (
    <main
      id="main"
      className="mx-auto flex w-full max-w-measure flex-1 flex-col items-center justify-center gap-4 px-4 py-16 text-center"
    >
      <Heading level={1}>Something went wrong</Heading>
      <Text tone="quiet">Please try again later.</Text>
      <div className="flex flex-wrap justify-center gap-3">
        <TryAgainLink href={`/stories/${slug}`} />
        <TextLink href="/stories" kind="standalone" className="px-2">
          Browse stories
        </TextLink>
      </div>
      {/* Each try that fails is a new error, with its own reference. */}
      <ErrorReference key={randomUUID()} />
    </main>
  );
}

/**
 * A published story, server-rendered from api-public-read. Unknown slugs get the 404
 * page; if api-public-read can't be reached, StoryUnavailable says so. Related stories are optional: if they can't load, the story shows
 * without them.
 */
export default async function StoryPage({ params }: Props) {
  // Read for each request, as every page is (the root layout): its media links are signed then.
  await connection();
  const { slug } = await params;
  let result;
  try {
    result = await getPublicStory(slug);
  } catch (err) {
    if (!(err instanceof StoriesUnavailableError)) throw err;
    logStoriesUnavailable('story', err);
    if (err.restartingSeconds !== undefined)
      return (
        <RestartingMessage seconds={err.restartingSeconds} variant="page" />
      );
    return <StoryUnavailable slug={slug} />;
  }
  if (result.kind === 'not_found') notFound();
  const story = result.story;
  return (
    <main id="main" className="w-full flex-1 px-4 py-8 sm:px-10 sm:py-12">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLdScript(articleJsonLd(story)) }}
      />
      <StoryView
        story={story}
        related={await related(story.slug)}
        // Take down for moderators, filled in by their browser; the same page for everyone.
        staff={<StoryTakeDown storyId={story.id} apiAdminUrl={apiAdminUrl()} />}
      />
    </main>
  );
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  await connection();
  const { slug } = await params;
  try {
    const result = await getPublicStory(slug);
    if (result.kind === 'story') {
      const { story } = result;
      // The site's brand card, not the story's picture: media links are signed and expire in
      // hours, while share previews are cached for much longer.
      return pageMetadata({
        title: story.title,
        description: storyStart(story.body),
        path: `/stories/${story.slug}`,
        openGraph: {
          type: 'article',
          publishedTime: story.publishedAt,
          tags: story.themes.map((t) => t.name),
        },
      });
    }
  } catch (err) {
    // The page shows StoryUnavailable (and logs it); not for search engines.
    if (err instanceof StoriesUnavailableError)
      return { robots: { index: false, follow: true } };
    // Anything else: the page itself shows the error.
  }
  return {};
}
