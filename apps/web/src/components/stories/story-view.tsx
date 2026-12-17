import Link from 'next/link';
import type { StorySummary } from '@/lib/browse';
import type { PublicStory } from '@/lib/public-stories';
import { RelatedStories } from './related-stories';
import { StoryHeart } from './heart-button';
import { ShareMenu } from './share-menu';
import { StoryMedia } from './story-media';
import { StoryText } from './story-text';
import { StoryTranscript, TranscriptButton } from './transcript';
import { Button, Card, Chip, Heading, Quote, Text } from '@heisreal/web-ui';

/** The reading column (Joel 2026-10-24): at most 80 characters a line, centred. */
const COLUMN = 'mx-auto w-full max-w-measure min-w-0';

export const published = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'long',
    timeZone: 'Europe/London',
  }).format(new Date(iso));

function Meta({
  story,
  dateLine,
  center = false,
}: {
  story: StoryContent;
  dateLine: React.ReactNode;
  center?: boolean;
}) {
  return (
    <>
      <Text size="small" tone="quiet" className="mt-3">
        {dateLine} by {story.bylineName ?? 'Anonymous'}
      </Text>
      {story.themes.length > 0 && (
        <ul
          className={`mt-5 flex flex-wrap gap-2 ${center ? 'justify-center' : ''}`}
          aria-label="Themes"
        >
          {story.themes.map((t) => (
            <li key={t.id}>
              <Chip asChild>
                <Link href={`/stories?theme=${t.id}`}>{t.name}</Link>
              </Chip>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** After the story: related stories, then a calm call to action. */
function KeepExploring({ related }: { related: StorySummary[] }) {
  return (
    <aside
      className="mt-12 space-y-4 lg:mt-16 lg:space-y-12"
      aria-label="Keep exploring"
    >
      <RelatedStories stories={related} />
      <Card asChild className="mx-auto max-w-measure p-5">
        <section aria-labelledby="resonate">
          <Heading level={2} size="sub" id="resonate" className="mb-2">
            Does this resonate?
          </Heading>
          <Text size="small" tone="quiet" className="mb-4">
            If this story has touched you, there are ways to keep exploring.
          </Text>
          <Button asChild className="w-full">
            <Link href="/next-steps">Next steps</Link>
          </Button>
        </section>
      </Card>
    </aside>
  );
}

/** What a story's article shows: the public story page's, and moderators' review (M3). */
export type StoryContent = Pick<
  PublicStory,
  | 'id'
  | 'title'
  | 'description'
  | 'body'
  | 'bylineName'
  | 'primaryFormat'
  | 'media'
  | 'image'
  | 'themes'
>;

/**
 * The row under a story's media: the heart at its start, Share and the Transcript button at its
 * end. Nothing when the page has none of them.
 */
function Toolbar({
  heart,
  share,
  transcript,
  written,
}: {
  heart?: React.ReactNode;
  share?: React.ReactNode;
  transcript: boolean;
  written: boolean;
}) {
  if (!heart && !share && !transcript) return null;
  return (
    <div
      className={`${COLUMN} flex flex-wrap items-center gap-2 border-b border-border py-3 ${heart ? 'justify-between' : 'justify-end'} ${written ? 'mt-8' : ''}`}
    >
      {heart}
      {transcript ? (
        <div className="flex flex-wrap items-center gap-2">
          {share}
          <TranscriptButton />
        </div>
      ) : (
        share
      )}
    </div>
  );
}

/** A video or audio story's player and the row under it, with its transcript if it has one. */
function Player({
  audio,
  media,
  toolbar,
  transcript,
}: {
  audio: boolean;
  media: React.ReactNode;
  toolbar: React.ReactNode;
  transcript: PublicStory['transcript'];
}) {
  if (!transcript) {
    return (
      <>
        {media}
        {toolbar}
      </>
    );
  }
  return (
    <StoryTranscript
      paragraphs={transcript}
      format={audio ? 'audio' : 'video'}
      media={media}
      toolbar={toolbar}
    />
  );
}

/**
 * A story's article, from the mockups' story pages: the public story page's and, through the
 * same parts, the moderators' review page (M3 plan PR 1), so moderators see what the public
 * will. Video and audio: the player first, then the title, then the person's own text. Written:
 * a centred header, the description as a pull quote, then the text. `dateLine` says when
 * ("Shared …"); `heart` and `share` are the public page's, in the row under the media; `after`
 * follows the text; `speedMenu` turns on the player's playback-speed menu. `transcript`: the
 * paragraphs of a video or audio story's file, beside or under the player on both pages
 * (REQ-TRN-014, REQ-TRN-024); its button joins that row. A written story never shows one.
 */
export function StoryArticle({
  story,
  dateLine,
  heart,
  share,
  after,
  speedMenu = false,
  transcript,
}: {
  story: StoryContent;
  dateLine: React.ReactNode;
  heart?: React.ReactNode;
  share?: React.ReactNode;
  after?: React.ReactNode;
  speedMenu?: boolean;
  transcript?: PublicStory['transcript'];
}) {
  const paragraphs = (story.body ?? '').split(/\n{2,}/).filter((p) => p.trim());
  const written = story.primaryFormat === 'written';
  const initial = [
    ...(story.bylineName?.trim() || story.title),
  ][0]?.toUpperCase();
  const media = <StoryMedia story={story} speedMenu={speedMenu} />;
  const spoken = !written && transcript?.length ? transcript : null;
  const toolbar = (
    <Toolbar
      heart={heart}
      share={share}
      transcript={Boolean(spoken)}
      written={written}
    />
  );

  return (
    // One centred column at every width. The reading column (max-w-measure, Joel 2026-10-24) holds
    // the title block, the share row and the text, so their edges line up. From 1024 px the
    // media breaks out of it, centred, to the design's narrow container (50rem): wide enough
    // that a video or picture keeps about the size it had beside the sidebar, never so wide
    // that it dwarfs the text. Related stories use the same band. Below 1024 px everything
    // keeps the reading column, as before. overflow-wrap: anywhere: long words and pasted
    // links wrap instead of widening the page.
    <article
      className="mx-auto w-full max-w-measure [overflow-wrap:anywhere] lg:max-w-narrow"
      aria-labelledby={`story-${story.id}`}
    >
      <div data-story-hero="">
        {written ? (
          <>
            <header className={`${COLUMN} text-center`}>
              {!story.image?.url && (
                <span
                  aria-hidden="true"
                  // eslint-disable-next-line @heisreal/web-ui/no-text-look -- the initial drawn in place of a picture, decoration no piece draws
                  className="mx-auto mb-6 flex size-20 items-center justify-center rounded-full bg-brand-strong text-3xl font-bold text-on-media shadow-lg"
                >
                  {initial}
                </span>
              )}
              <Heading
                level={1}
                id={`story-${story.id}`}
                className="mx-auto max-w-[24ch]"
              >
                {story.title}
              </Heading>
              <Meta story={story} dateLine={dateLine} center />
            </header>
            {media}
            {toolbar}
          </>
        ) : (
          <>
            <Player
              audio={story.primaryFormat === 'audio'}
              media={media}
              toolbar={toolbar}
              transcript={spoken}
            />
            <header className={`${COLUMN} mt-8`}>
              <Heading level={1} id={`story-${story.id}`}>
                {story.title}
              </Heading>
              <Meta story={story} dateLine={dateLine} />
            </header>
          </>
        )}
      </div>

      <div data-story-text="" className={`${COLUMN} mt-10`}>
        {written ? (
          <Quote>{story.description}</Quote>
        ) : (
          <Text size="intro" tone="quiet">
            {story.description}
          </Text>
        )}
        {paragraphs.length > 0 && (
          <>
            {!written && (
              <Heading level={2} size="eyebrow" className="mt-10">
                In their words
              </Heading>
            )}
            <StoryText id={`story-${story.id}-text`} paragraphs={paragraphs} />
          </>
        )}
      </div>
      {after}
    </article>
  );
}

/**
 * A published story, server-rendered: the story's article with share, themes that lead
 * to browse, and, after the story ends, related stories and "Does this resonate?" (below it at
 * every width, never beside it: Joel, 2026-10-25, a sidebar felt like an ad and took space from
 * the story).
 * No breadcrumb (Joel, 2026-10-24; design principles): it could show only one of a story's
 * themes; the header's Stories link and the theme chips are the ways back.
 * The person's own heart sits beside Share (M2; filled in by the browser). "This helped
 * me" and "Concern" from the mockups come later (M6).
 */
export function StoryView({
  story,
  related,
  staff,
}: {
  story: PublicStory;
  related: StorySummary[];
  /** Staff-only controls the browser fills in (Take down), after the story's text. */
  staff?: React.ReactNode;
}) {
  return (
    <StoryArticle
      story={story}
      transcript={story.transcript}
      dateLine={
        <>
          Shared{' '}
          <time dateTime={story.publishedAt}>
            {published(story.publishedAt)}
          </time>
        </>
      }
      heart={<StoryHeart storyId={story.id} />}
      share={<ShareMenu title={story.title} />}
      after={
        <>
          {staff}
          <KeepExploring related={related} />
        </>
      }
    />
  );
}
