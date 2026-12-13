import { Controller, Get, Inject, Module, Param, Res } from '@nestjs/common';
import { clipPicture, MediaUrls } from '@heisreal/story-cards';
import type { TranscriptParagraph } from '@heisreal/contracts/transcript';
import type { Response } from 'express';
import { representationETag, withETag } from '../caching';
import { BrowseController } from './browse.controller';
import { isSlug, notFound } from './slug';
import { StoriesStore, type StoryRow } from './stories.store';

/** `components.yaml#/components/schemas/StoryPublic`. */
export interface StoryPublic {
  id: string;
  slug: string;
  title: string;
  description: string;
  body: string | null;
  bylineName: string | null;
  primaryFormat: 'video' | 'audio' | 'written';
  media: MediaPlayback[];
  image: StoryImage | null;
  /** The transcript of the video or audio file the story uses (TC3); `null` when none. */
  transcript: TranscriptParagraph[] | null;
  themes: { id: string; name: string }[];
  publishedAt: string;
  updatedAt?: string;
  version: number;
}

export interface MediaPlayback {
  format: 'video' | 'audio';
  playbackUrl: string | null;
  thumbnailUrl: string | null;
  width: number | null;
  height: number | null;
  captionsUrl: string | null;
  durationSeconds: number | null;
}

/** `components.yaml#/components/schemas/StoryImage`. */
export interface StoryImage {
  url: string | null;
  width: number;
  height: number;
}

function toPublic(row: StoryRow, urls: MediaUrls): StoryPublic {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    body: row.body ?? null,
    bylineName: row.bylineName ?? null,
    primaryFormat: row.primaryFormat,
    // Signed, expiring links (MediaUrls), never bare ids or storage paths. Only
    // approved stories are read, so only published media is signed. Captions come with M7.
    // The picture shown before playing: the person's own image wins over Bunny's thumbnail
    // (clipPicture, M2 plan PR 10). A video's box keeps the video's size; an audio file's is its
    // picture's (Joel, 2026-10-24).
    media: (row.media ?? []).map((m) => {
      const picture = clipPicture(m, row.image, urls);
      return {
        format: m.format,
        playbackUrl: urls.playbackUrl(m.bunnyVideoId),
        thumbnailUrl: picture.url,
        width: (m.format === 'audio' ? picture.width : m.width) ?? null,
        height: (m.format === 'audio' ? picture.height : m.height) ?? null,
        captionsUrl: null,
        // One clip per story: the first clip's duration.
        durationSeconds: row.durationSeconds ?? null,
      };
    }),
    image: row.image
      ? {
          url: urls.imageUrl(row.image.path),
          width: row.image.width,
          height: row.image.height,
        }
      : null,
    transcript: row.transcript ?? null,
    themes: row.themes ?? [],
    publishedAt: row.publishedAt,
    ...(row.updatedAt ? { updatedAt: row.updatedAt } : {}),
    version: row.version,
  };
}

/** api-public-read.yaml, tag Stories: `GET /v1/stories/{slug}` (M0 task 0.9). */
@Controller('v1/stories')
export class StoriesController {
  constructor(
    private readonly stories: StoriesStore,
    @Inject(MediaUrls) private readonly urls: MediaUrls,
  ) {}

  @Get(':slug')
  async getStoryBySlug(
    @Param('slug') slug: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StoryPublic | undefined> {
    if (!isSlug(slug)) throw notFound();
    const row = await this.stories.bySlug(slug);
    if (!row) throw notFound();
    const story = toPublic(row, this.urls);
    return withETag(res, story, representationETag(story));
  }
}

// BrowseController first: `GET /v1/stories` and `…/{slug}/related` before `…/{slug}`.
@Module({
  controllers: [BrowseController, StoriesController],
  providers: [StoriesStore],
})
export class StoriesModule {}
