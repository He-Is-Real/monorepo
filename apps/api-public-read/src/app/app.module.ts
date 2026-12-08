import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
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
} from '@heisreal/http';
import { SecretsModule, SecretsService } from '@heisreal/secrets';
import { LegalController, LegalModule } from './legal/legal.controller';
import { MediaUrlsModule } from '@heisreal/story-cards';
import {
  SiteVideosController,
  SiteVideosModule,
} from './site-videos/site-videos.controller';
import { BrowseController } from './stories/browse.controller';
import { StoriesController, StoriesModule } from './stories/stories.controller';
import { ThemesController, ThemesModule } from './themes/themes.controller';
import { PublicAnswerCache, PublicCacheInterceptor } from './public-cache';
import { SearchEventInterceptor } from './stories/search-events';
import { websiteKeyFromSecret } from './website-key';

@Module({
  imports: [
    SecretsModule,
    // The log keys (log-hmac, log-search-hmac) for the request's wide event (libs/http).
    LogKeysModule,
    DatabaseModule,
    // web's own server carries the website key and shares one large allowance.
    // Nest's usual body parsers, applied after the limits (configure below).
    RateLimitModule.forRoot({
      bodyParsers: {},
      websiteKey: {
        inject: [SecretsService],
        useFactory: websiteKeyFromSecret,
      },
    }),
    MediaUrlsModule,
    HealthModule.forService('api-public-read'),
    StoriesModule,
    ThemesModule,
    LegalModule,
    SiteVideosModule,
  ],
  // RFC 9457 errors. api-user and api-admin adopt it with their first M1/M2 commands.
  // Recent public answers from memory, for 30 seconds at most (public-cache.ts).
  providers: [
    { provide: APP_FILTER, useClass: ProblemFilter },
    { provide: PublicAnswerCache, useFactory: () => new PublicAnswerCache() },
    // Before the cache, so a search answered from memory still writes its search event.
    { provide: APP_INTERCEPTOR, useClass: SearchEventInterceptor },
    { provide: APP_INTERCEPTOR, useClass: PublicCacheInterceptor },
    // After the cache, so a remembered answer is still served while the database restarts;
    // anything else is `503 service_restarting` at once.
    { provide: APP_INTERCEPTOR, useClass: DatabaseAvailabilityInterceptor },
  ],
})
export class AppModule implements NestModule {
  constructor(private readonly rateLimits: RateLimits) {}

  // Rate limits (Joel 2026-11-21; groups and numbers in libs/http limits.ts). Each group logs
  // only an address's first refusal in a window, without the address (REQ-LIM-021). The body
  // parsers come after them (libs/http body-parsers.ts: Nest's own would run first), so an
  // address over its limit is refused before its body is read.
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(this.rateLimits.publicReads())
      .forRoutes(
        StoriesController,
        BrowseController,
        ThemesController,
        LegalController,
        SiteVideosController,
      );
    consumer.apply(this.rateLimits.for('health')).forRoutes(HealthController);
    consumer.apply(...this.rateLimits.bodyParsers()).forRoutes('*');
  }
}
