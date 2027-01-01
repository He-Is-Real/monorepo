import { Module } from '@nestjs/common';
import { RATING_QUEUE, ratingQueueFromEnv } from '@heisreal/rating-queue';
import { StaffModule } from '../staff/staff.controller';
import { AiCheckController } from './ai-check.controller';
import { AiChecks } from './ai-checks';
import { ChecksStore } from './checks.store';
import { RatingConfigsController } from './rating-configs.controller';
import { RatingConfigsStore } from './rating-configs.store';
import { RatingsController } from './ratings.controller';
import { RatingsStore } from './ratings.store';
import { StoryRatingsStore } from './story-ratings.store';
import { TestDatasetController } from './test-dataset.controller';
import { TestDatasetStore } from './test-dataset.store';
import { TestResultsController } from './test-results.controller';
import { TestStoriesStore } from './test-stories.store';

@Module({
  imports: [StaffModule],
  controllers: [
    AiCheckController,
    RatingConfigsController,
    RatingsController,
    TestDatasetController,
    TestResultsController,
  ],
  providers: [
    { provide: RATING_QUEUE, useFactory: () => ratingQueueFromEnv() },
    AiChecks,
    ChecksStore,
    RatingConfigsStore,
    RatingsStore,
    StoryRatingsStore,
    TestDatasetStore,
    TestStoriesStore,
  ],
  exports: [AiChecks, StoryRatingsStore],
})
export class AiCheckModule {}
