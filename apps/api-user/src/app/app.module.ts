import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
  RequestMethod,
} from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { ApiUserAuthenticator, ClerkAuthModule } from '@heisreal/auth';
import {
  DatabaseAvailabilityInterceptor,
  DatabaseModule,
} from '@heisreal/database';
import { HealthController, HealthModule } from '@heisreal/health';
import {
  LogKeysModule,
  ProblemFilter,
  RateLimitModule,
  RateLimits,
  route,
} from '@heisreal/http';
import { SecretsModule } from '@heisreal/secrets';
import { MediaUrlsModule } from '@heisreal/story-cards';
import { AccountController, AccountModule } from './account/account.controller';
import {
  ClerkWebhookController,
  ErasureModule,
} from './erasure/erasure.module';
import { ExportController, ExportModule } from './export/export.controller';
import {
  ErrorReportsController,
  ErrorReportsModule,
} from './error-reports/error-reports.controller';
import {
  FavouritesController,
  FavouritesModule,
} from './favourites/favourites.controller';
import {
  BunnyWebhookController,
  BunnyWebhookModule,
} from './media/bunny-webhook';
import { BunnyStreamModule } from './stories/bunny-stream.module';
import { StoriesController, StoriesModule } from './stories/stories.controller';

@Module({
  imports: [
    SecretsModule,
    // The log keys (log-hmac, log-search-hmac) for the request's wide event (libs/http).
    LogKeysModule,
    DatabaseModule,
    // The body parsers, applied after the limits, keep the raw body (configure below).
    RateLimitModule.forRoot({ bodyParsers: { rawBody: true } }),
    // Task 0.5: Clerk session tokens, verified without the network. The person's `user` row
    // is created on first use, on api-user's own login; their queries then run in their
    // own session. Every route declares its minimum role (the contract's x-required-role)
    // or @NoRoleRequired, or the app won't start (fail closed). "Agree first" (plan 4e) is
    // the database's: it refuses the person's writes until they agree (403, agreements.ts).
    ClerkAuthModule.forRoot({ authenticator: ApiUserAuthenticator }),
    // Bunny Stream: uploads (PR 7) and erasure's video deletions.
    BunnyStreamModule,
    // M2 plan PR 11: erasure for "Delete my account" and Clerk's user.deleted webhook: one erasure
    // function for both.
    ErasureModule,
    // Media ready (M2 plan item 13): Bunny's "finished", "failed" and "deleted" notices,
    // checked, written to the mediaJob table and sent on media-jobs for the media worker.
    BunnyWebhookModule,
    // The account bootstrap, agreeing (plan 4e) and "Delete my account".
    AccountModule,
    // Hearts (M2). Their cards carry signed thumbnail and image links, signed like
    // api-public-read's; without the BUNNY_* variables signing is off and links are null.
    MediaUrlsModule,
    FavouritesModule,
    // M2 plan PR 12: "Download my data" (Art 15, Art 20), with ErasureModule's Clerk client.
    ExportModule,
    // M2 plan PR 4: the submit flow for written stories.
    StoriesModule,
    // The browser's error reports: one log line each, nothing stored.
    ErrorReportsModule,
    HealthModule.forService('api-user'),
  ],
  // Every error as an RFC 9457 problem; unknown errors never say why.
  // The database restarting (Spot) is `503 service_restarting`, at once, not a hung request.
  providers: [
    { provide: APP_FILTER, useClass: ProblemFilter },
    { provide: APP_INTERCEPTOR, useClass: DatabaseAvailabilityInterceptor },
  ],
})
export class AppModule implements NestModule {
  constructor(private readonly rateLimits: RateLimits) {}

  // Rate limits (Joel 2026-11-21; groups and numbers in libs/http limits.ts), per
  // address. Clerk's and Bunny's webhooks share `webhooks` (WES-6); their signatures are checked
  // after it, over the raw body. Each group logs only an address's first refusal in a window,
  // without the address (REQ-LIM-021).
  //
  // The body parsers come after the limits (libs/http body-parsers.ts: Nest's own would run
  // first), so an address over its limit is refused before its body is read. They keep the raw
  // body: Clerk's and Bunny's webhooks are verified over the exact bytes they signed. Story edits'
  // JSON Merge Patch is read later still, by StoriesModule (merge-patch-body.ts).
  configure(consumer: MiddlewareConsumer) {
    const limits = this.rateLimits;
    consumer
      .apply(
        limits.byMethod({
          read: 'accountReads',
          write: 'accountWrites',
          delete: 'deletion',
        }),
      )
      .forRoutes(AccountController, StoriesController);
    consumer
      .apply(limits.byMethod({ read: 'accountReads', write: 'accountWrites' }))
      .forRoutes(FavouritesController);
    // Upload grants count here as well as in accountWrites.
    consumer
      .apply(limits.for('uploadGrants'))
      .forRoutes(route('v1/stories/:id/upload-url', RequestMethod.POST));
    consumer.apply(limits.for('dataExport')).forRoutes(ExportController);
    consumer
      .apply(limits.for('errorReports'))
      .forRoutes(ErrorReportsController);
    consumer.apply(limits.for('health')).forRoutes(HealthController);
    consumer
      .apply(limits.for('webhooks'))
      .forRoutes(ClerkWebhookController, BunnyWebhookController);
    consumer.apply(...limits.bodyParsers()).forRoutes('*');
  }
}
