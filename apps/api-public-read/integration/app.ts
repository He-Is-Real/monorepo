import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SURREAL } from '@heisreal/database';
import type { TestDatabase } from '@heisreal/database/integration-testing';
import {
  RATE_LIMIT_CLOCK,
  RATE_LIMITS_ACTIVE,
  useSecurityHeaders,
  WEBSITE_KEY,
  wideEvents,
} from '@heisreal/http';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import type { Surreal } from 'surrealdb';
import { AppModule } from '../src/app/app.module';
import { MediaUrls } from '@heisreal/story-cards';
import { checkResponsesAgainstContract } from './contract';
import { PublicAnswerCache } from '../src/app/public-cache';
import {
  SITE_VIDEOS,
  type SiteVideos,
} from '../src/app/site-videos/site-videos.controller';

/** Where the answer cache's clock starts when a test doesn't give one: any fixed time. */
const START = Date.UTC(2026, 10, 5, 12);

/**
 * api-public-read's real AppModule (every controller, the health check and the error format)
 * on its own read-only login, listening locally. Only what reaches outside is swapped:
 * the database connection is the test database's, Secret Manager is never called, and media
 * signing is off unless a `MediaUrls` is given. `connection` replaces the login, e.g. with a
 * closed one to stand for a database that's down. Site videos are none unless given.
 *
 * The in-memory answer cache runs on a test clock that stands still: `now` if given (e.g.
 * the media signer's), else one the test moves with `passTime`. A test that changes the
 * database after reading it moves the clock past the 30 seconds, as a visitor would wait.
 *
 * Rate limits are off, as everywhere off Cloud Run, unless `rateLimits` turns them on: with
 * that clock, and the website key web's server would send (none if not given).
 */
export async function startPublicRead(
  t: TestDatabase,
  media: MediaUrls = new MediaUrls(null),
  connection?: Surreal,
  {
    siteVideos = new Map(),
    now,
    cacheCapacity,
    rateLimits,
    wideEvents: withWideEvents = false,
    securityHeaders = false,
  }: {
    siteVideos?: SiteVideos;
    now?: () => number;
    cacheCapacity?: number;
    rateLimits?: { now: () => number; websiteKey?: string };
    /** Each request's wide event, as main.ts adds it (written to `LOG_SINKS`). */
    wideEvents?: boolean;
    /** The security headers, as main.ts adds them (libs/http). */
    securityHeaders?: boolean;
  } = {},
): Promise<{
  app: INestApplication;
  url: string;
  passTime: (ms: number) => void;
}> {
  let clock = START;
  const cache = new PublicAnswerCache(now ?? (() => clock), cacheCapacity);
  const db = connection ?? (await t.service('api_public_read'));
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(SURREAL)
    .useValue(db)
    .overrideProvider(MediaUrls)
    .useValue(media)
    .overrideProvider(SITE_VIDEOS)
    .useValue(siteVideos)
    .overrideProvider(PublicAnswerCache)
    .useValue(cache)
    .overrideProvider(SECRET_MANAGER_CLIENT)
    .useValue({})
    .overrideProvider(SECRETS_PROJECT)
    .useValue('test-project')
    .overrideProvider(RATE_LIMITS_ACTIVE)
    .useValue(!!rateLimits)
    .overrideProvider(RATE_LIMIT_CLOCK)
    .useValue(rateLimits?.now ?? Date.now)
    .overrideProvider(WEBSITE_KEY)
    .useValue(async () => rateLimits?.websiteKey)
    .compile();
  const app = moduleRef.createNestApplication({ logger: false });
  checkResponsesAgainstContract(app);
  if (withWideEvents) app.use(wideEvents('api-public-read'));
  if (securityHeaders) useSecurityHeaders(app);
  await app.listen(0, '127.0.0.1');
  return {
    app,
    url: await app.getUrl(),
    passTime: (ms) => {
      clock += ms;
    },
  };
}
