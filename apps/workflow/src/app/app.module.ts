import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import {
  DatabaseAvailabilityInterceptor,
  DatabaseModule,
} from '@heisreal/database';
import { HealthModule } from '@heisreal/health';
import { LogKeysModule, ProblemFilter } from '@heisreal/http';
import { RATING_QUEUE, ratingQueueFromEnv } from '@heisreal/rating-queue';
import { SecretsModule, SecretsService } from '@heisreal/secrets';
import {
  BUNNY_CAPTIONS,
  createBunnyCaptions,
} from '@heisreal/story-cards/captions';
import { WRITER_BUNNY, writerBunnyFromEnv } from './bunny';
import { MediaJobsController } from './media-jobs.controller';
import { MEDIA_QUEUE, mediaQueueFromEnv } from './media-queue';
import { OPENROUTER, openRouterFromEnv } from './rating/openrouter';
import { RatingJobsController } from './rating/rating-jobs.controller';

@Module({
  imports: [
    SecretsModule,
    // The log keys (request bodies are long text: hashed unless the call fails).
    LogKeysModule,
    DatabaseModule,
    HealthModule.forService('workflow'),
  ],
  controllers: [MediaJobsController, RatingJobsController],
  // Every error as an RFC 9457 problem; unknown errors never say why (a 500: the worker leaves the job in the queue).
  // The database restarting (Spot) is `503 service_restarting`, at once, not a hung request.
  providers: [
    { provide: APP_FILTER, useClass: ProblemFilter },
    { provide: APP_INTERCEPTOR, useClass: DatabaseAvailabilityInterceptor },
    // Bunny's library key and the images token key, and the job queue for the jobs it opens itself.
    {
      provide: WRITER_BUNNY,
      inject: [SecretsService],
      useFactory: (secrets: SecretsService) => writerBunnyFromEnv(secrets),
    },
    // Bunny's captions on a published story's video (TC13, TC14 A): the same library key.
    {
      provide: BUNNY_CAPTIONS,
      inject: [SecretsService],
      useFactory: (secrets: SecretsService) => createBunnyCaptions(secrets),
    },
    { provide: MEDIA_QUEUE, useFactory: () => mediaQueueFromEnv() },
    // The AI check: its switch and queue, and OpenRouter.
    { provide: RATING_QUEUE, useFactory: () => ratingQueueFromEnv() },
    {
      provide: OPENROUTER,
      inject: [SecretsService],
      useFactory: (secrets: SecretsService) => openRouterFromEnv(secrets),
    },
  ],
})
export class AppModule {}
