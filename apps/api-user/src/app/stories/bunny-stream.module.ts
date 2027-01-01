import { Global, Module } from '@nestjs/common';
import { SecretsService } from '@heisreal/secrets';
import {
  BUNNY_STREAM,
  createBunnyStream,
} from '@heisreal/story-cards/bunny-stream';
import {
  BUNNY_CAPTIONS,
  createBunnyCaptions,
} from '@heisreal/story-cards/captions';
import {
  DEFAULT_STORY_MEDIA_BUDGET_MS,
  STORY_MEDIA_BUDGET_MS,
} from '@heisreal/story-cards/story-media';
import { BUNNY_STORAGE, createImageStore } from './bunny-storage';

/**
 * Bunny Stream for uploads (M2 plan PR 7) and erasure's video deletions: null when off (no
 * BUNNY_STREAM_API_KEY_SECRET). The images storage zone (M2 plan PR 10) for picture uploads and
 * erasure's picture deletions: null when off (no BUNNY_STORAGE_PASSWORD_SECRET).
 */
@Global()
@Module({
  providers: [
    {
      provide: BUNNY_STREAM,
      inject: [SecretsService],
      useFactory: (secrets: SecretsService) => createBunnyStream(secrets),
    },
    {
      provide: BUNNY_STORAGE,
      inject: [SecretsService],
      useFactory: (secrets: SecretsService) => createImageStore(secrets),
    },
    { provide: STORY_MEDIA_BUDGET_MS, useValue: DEFAULT_STORY_MEDIA_BUDGET_MS },
    {
      provide: BUNNY_CAPTIONS,
      inject: [SecretsService],
      useFactory: (secrets: SecretsService) => createBunnyCaptions(secrets),
    },
  ],
  exports: [BUNNY_STREAM, BUNNY_STORAGE, STORY_MEDIA_BUDGET_MS, BUNNY_CAPTIONS],
})
export class BunnyStreamModule {}
