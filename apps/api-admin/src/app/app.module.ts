import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import {
  ApiAdminAuthenticator,
  ClerkAuthModule,
  PersonSessions,
} from '@heisreal/auth';
import {
  DatabaseAvailabilityInterceptor,
  DatabaseModule,
} from '@heisreal/database';
import { HealthController, HealthModule } from '@heisreal/health';
import { LogKeysModule, RateLimitModule, RateLimits } from '@heisreal/http';
import { SecretsModule } from '@heisreal/secrets';
import { MediaUrlsModule } from '@heisreal/story-cards';
import {
  BlockListController,
  BlockListModule,
} from './block-list/block-list.controller';
import {
  LegalDocumentsController,
  LegalDocumentsModule,
} from './legal-documents/legal-documents.controller';
import {
  ModerationController,
  ModerationModule,
} from './moderation/moderation.controller';
import { StaffController, StaffModule } from './staff/staff.controller';
import {
  AllStoriesController,
  AllStoriesModule,
} from './stories/all-stories.controller';
import {
  SubmissionSettingsController,
  SubmissionSettingsModule,
} from './submission-settings/submission-settings.controller';
import { AiCheckController } from './ai-check/ai-check.controller';
import { AiCheckModule } from './ai-check/ai-check.module';
import { RatingConfigsController } from './ai-check/rating-configs.controller';
import { RatingsController } from './ai-check/ratings.controller';
import { TestDatasetController } from './ai-check/test-dataset.controller';
import { TestResultsController } from './ai-check/test-results.controller';
import { BODY_PARSERS } from './body-parser';
import { signInRefusal } from './sign-in-refusal';
import { StaffProblemFilter } from './staff-problem.filter';
import { ThemesController, ThemesModule } from './themes/themes.controller';

@Module({
  imports: [
    SecretsModule,
    // The log keys (log-hmac, log-search-hmac) for the request's wide event (libs/http).
    LogKeysModule,
    DatabaseModule,
    // The body parsers it reads with, after the sign-in limit (body-parser.ts).
    RateLimitModule.forRoot({ bodyParsers: BODY_PARSERS }),
    // Task 0.5 (Clerk holds the roles): Clerk session tokens, and every route must declare its minimum role
    // (@RequiresRole, the contract's x-required-role) or @NoRoleRequired; the app won't start
    // otherwise. Staff need an existing `user` row: api-admin's login can't create one.
    ClerkAuthModule.forRoot({ authenticator: ApiAdminAuthenticator }),
    HealthModule.forService('api-admin'),
    // Moderators' one-hour player and picture links (M3 plan PR 1, concern C6), signed like
    // api-public-read's; without the BUNNY_* variables signing is off and links are null.
    MediaUrlsModule,
    AiCheckModule,
    AllStoriesModule,
    BlockListModule,
    LegalDocumentsModule,
    ModerationModule,
    StaffModule,
    SubmissionSettingsModule,
    ThemesModule,
  ],
  // Every error as an RFC 9457 problem; only signed-in staff are told why (staff-problem.filter.ts).
  // The database restarting (Spot) is `503 service_restarting`, at once, not a hung request.
  providers: [
    { provide: APP_FILTER, useClass: StaffProblemFilter },
    { provide: APP_INTERCEPTOR, useClass: DatabaseAvailabilityInterceptor },
  ],
})
export class AppModule implements NestModule {
  constructor(
    private readonly rateLimits: RateLimits,
    private readonly people: PersonSessions,
  ) {}

  // Rate limits (Joel 2026-11-21; groups and numbers in libs/http limits.ts):
  // signed-in staff aren't limited; only requests refused for sign-in count, per address, and an
  // address over that gets the generic error before sign-in is checked or the body is read
  // (REQ-LIM-007). Health has its own. Each group logs only an address's first refusal in a
  // window, without the address (REQ-LIM-021). The body parsers come last (libs/http
  // body-parsers.ts: Nest's own would run before any of this).
  configure(consumer: MiddlewareConsumer) {
    const limits = this.rateLimits;
    consumer
      .apply(limits.refusals('staffRefused', signInRefusal(this.people)))
      .forRoutes(
        AiCheckController,
        AllStoriesController,
        BlockListController,
        LegalDocumentsController,
        ModerationController,
        RatingConfigsController,
        RatingsController,
        StaffController,
        SubmissionSettingsController,
        TestDatasetController,
        TestResultsController,
        ThemesController,
      );
    consumer.apply(limits.for('health')).forRoutes(HealthController);
    consumer.apply(...limits.bodyParsers()).forRoutes('*');
  }
}
