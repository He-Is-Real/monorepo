import { createHash, timingSafeEqual } from 'node:crypto';
import {
  type DynamicModule,
  type FactoryProvider,
  Global,
  Inject,
  Injectable,
  Module,
  type OnModuleInit,
  Optional,
  RequestMethod,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { currentEvent } from '@heisreal/logging/event';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import {
  type ClientRateLimitInfo,
  rateLimit,
  type Options,
  type Store,
} from 'express-rate-limit';
import { type BodyParserOptions, bodyParsers, readBody } from '../body-parsers';
import { sendServerError } from '../server-error';
import { FirstRefusals } from './first-refusals';
import { RATE_LIMITS, type RateLimit, type RateLimitGroup } from './limits';
import {
  callerKey,
  rateLimitsActive,
  SlidingWindowCounter,
} from './sliding-window';

/** The clock the counters read (tests give their own, so nothing waits on real time). */
export const RATE_LIMIT_CLOCK = Symbol('RATE_LIMIT_CLOCK');

/**
 * Whether limits are on: by default where Cloud Run runs the service ({@link rateLimitsActive}).
 * Only the rate-limit tests provide `true`; nothing a caller sends can change it.
 */
export const RATE_LIMITS_ACTIVE = Symbol('RATE_LIMITS_ACTIVE');

/**
 * The website key: a function giving the key web's server sends to api-public-read, or
 * undefined when there is none (then every caller is counted per address). Only api-public-read
 * provides it (`websiteKeyFromSecret`).
 */
export const WEBSITE_KEY = Symbol('WEBSITE_KEY');
export type WebsiteKey = () => Promise<string | undefined>;

/**
 * The app's body parser options (`RateLimitModule.forRoot({ bodyParsers })`), or null when the
 * app adds its parsers itself (worker-enrol).
 */
export const BODY_PARSERS = Symbol('BODY_PARSERS');

/** The header web's server sends the website key in, to api-public-read only. */
export const WEBSITE_KEY_HEADER = 'x-website-key';

/**
 * express-rate-limit's `store`, counting in a {@link SlidingWindowCounter} (its own MemoryStore
 * counts fixed windows). One per limiter, as the library requires.
 */
export class SlidingWindowStore implements Store {
  readonly localKeys = true;
  private readonly counter: SlidingWindowCounter;

  constructor(windowMs: number, now: () => number) {
    this.counter = new SlidingWindowCounter({ windowMs, now });
  }

  increment(key: string): ClientRateLimitInfo {
    // The library takes whole hits; the weighted count is rounded up, never down.
    const totalHits = Math.ceil(this.counter.hit(key));
    return { totalHits, resetTime: new Date(this.counter.windowEnd(key)) };
  }

  get(key: string): ClientRateLimitInfo {
    return {
      totalHits: Math.ceil(this.counter.peek(key)),
      resetTime: new Date(this.counter.windowEnd(key)),
    };
  }

  decrement(key: string): void {
    this.counter.undo(key);
  }

  resetKey(key: string): void {
    this.counter.reset(key);
  }

  resetAll(): void {
    this.counter.clear();
  }
}

/** HTTP methods that read: they take a controller's `read` group. */
const READS = new Set(['GET', 'HEAD']);

/** Which group a controller's requests count in: by method, reads and the rest. */
export interface MethodGroups {
  read?: RateLimitGroup;
  write?: RateLimitGroup;
  /** DELETE, when it has its own group (deletion: a busy account can still delete). */
  delete?: RateLimitGroup;
}

/**
 * The rate limiters (Joel 2026-11-21): express-rate-limit, set up once here for
 * the three APIs. Each API's module attaches groups to its controllers with Nest's own
 * middleware wiring (`consumer.apply(rateLimits.byMethod({ … })).forRoutes(SomeController)`).
 *
 * A limited caller gets exactly our generic server error (`sendServerError`: the same status,
 * headers and body as any unexpected failure), with no 429, no rate-limit or Retry-After
 * header and no wording of its own (Joel 2026-11-21: "we dont want people experimenting
 * with breaking or bypassing the rate limiter and being shown their progress"). Only our logs
 * say it was a limit: the request's wide event gets `rate_limit.group` and `decision`
 * (`allowed` or `refused`) and, when refused, `outcome: "rate_limited"` with its reference.
 * A group with `refusalLog: 'first'` (all the APIs' and worker-enrol's, REQ-LIM-021) writes only a
 * caller's first refused request in each window, without its address ({@link FirstRefusals}).
 *
 * The limiters run before the request body is read: each API is made with `API_OPTIONS` (no
 * Nest body parsers) and applies {@link RateLimits.bodyParsers} after its limiters. Only a
 * refusal that is logged reads the body, for its line ({@link RateLimits.refuse}).
 */
@Injectable()
export class RateLimits implements OnModuleInit {
  private readonly limiters = new Map<RateLimitGroup, RequestHandler>();
  private readonly now: () => number;
  private readonly active: boolean;
  private readonly parsers?: RequestHandler[];

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    @Optional() @Inject(RATE_LIMIT_CLOCK) now?: () => number,
    @Optional() @Inject(WEBSITE_KEY) private readonly websiteKey?: WebsiteKey,
    @Optional() @Inject(RATE_LIMITS_ACTIVE) active?: boolean,
    @Optional() @Inject(BODY_PARSERS) parsers?: BodyParserOptions | null,
  ) {
    this.now = now ?? Date.now;
    this.active = active ?? rateLimitsActive();
    this.parsers = parsers ? bodyParsers(parsers) : undefined;
  }

  /**
   * The app's body parsers, for its app module to apply after every limiter, for every route
   * (`consumer.apply(...rateLimits.bodyParsers()).forRoutes('*')`, last in `configure`). The app
   * is made with `API_OPTIONS`, so nothing reads a body before them.
   */
  bodyParsers(): RequestHandler[] {
    if (!this.parsers) {
      throw new Error('RateLimitModule.forRoot was given no bodyParsers');
    }
    return this.parsers;
  }

  /**
   * The caller's address comes from Google's front end, the one proxy in front of Cloud Run: it
   * appends the address it saw to `X-Forwarded-For`, so Express trusts exactly one hop
   * (`req.ip` = the header's last entry; anything before it is whatever the caller sent).
   * Without it every request would look like Google's, and everyone would share one count.
   */
  onModuleInit(): void {
    const app = this.adapterHost.httpAdapter?.getInstance() as
      { set?: (name: string, value: unknown) => void } | undefined;
    app?.set?.('trust proxy', 1);
  }

  /** The limiter for one group, created once (each with its own counters). */
  for(group: RateLimitGroup): RequestHandler {
    let limiter = this.limiters.get(group);
    if (!limiter) {
      limiter = this.create(group);
      this.limiters.set(group, limiter);
    }
    return limiter;
  }

  /** One middleware for a controller whose reads and writes count in different groups. */
  byMethod(groups: MethodGroups): RequestHandler {
    const pick = (method: string): RateLimitGroup | undefined =>
      READS.has(method)
        ? groups.read
        : method === 'DELETE' && groups.delete
          ? groups.delete
          : groups.write;
    // Created now, at start-up, not on the first request.
    for (const group of [groups.read, groups.write, groups.delete]) {
      if (group) this.for(group);
    }
    return (req: Request, res: Response, next: NextFunction) => {
      const group = pick(req.method);
      if (!group) return next();
      return this.for(group)(req, res, next);
    };
  }

  /**
   * api-public-read's reads: web's own server, carrying the website key, shares the
   * `website` allowance; everyone else is counted per address in `publicReads`. A missing or
   * wrong key is simply an ordinary caller.
   */
  publicReads(): RequestHandler {
    const website = this.for('website');
    const others = this.for('publicReads');
    return (req: Request, res: Response, next: NextFunction) => {
      this.isWebsite(req)
        .catch(() => false)
        .then((yes) => {
          if (yes) FROM_WEBSITE.add(req);
          (yes ? website : others)(req, res, next);
        });
    };
  }

  /**
   * A limit that counts only refused requests (api-admin's sign-in refusals), and refuses
   * an address over it before anything else runs. Other requests pass and aren't counted, so a
   * busy signed-in moderator's requests can't add up, however many run at once.
   *
   * - `refusedOnArrival`: requests sure to be refused (no sign-in at all) count as they arrive,
   *   so a burst of them sent at once is cut off at the limit, not after it. When one ends,
   *   `isRefusal` still judges it: if it was answered otherwise (its body refused before sign-in
   *   was checked), it is taken back from the window it was counted in, even when that window
   *   has since become the previous one.
   * - `isRefusal`: every other request is judged when it ends (answered, or the caller hung up;
   *   `res.writableFinished` tells which). It may answer a promise; a rejection counts as no.
   *
   * Our own small middleware on the same counter and generic error as the other groups, not an
   * express-rate-limit option: its `requestWasSuccessful` counts every request first and takes
   * back the good ones only when they finish, so a moderator's parallel requests would count
   * while they run, and one that finishes in the next window would be taken back from the wrong
   * one.
   */
  refusals(
    group: RateLimitGroup,
    {
      refusedOnArrival,
      isRefusal,
    }: {
      refusedOnArrival: (req: Request) => boolean;
      isRefusal: (req: Request, res: Response) => boolean | Promise<boolean>;
    },
  ): RequestHandler {
    if (!this.active) return (_req, _res, next) => next();
    const { limit, windowMs } = RATE_LIMITS[group];
    const counter = new SlidingWindowCounter({ windowMs, now: this.now });
    const count = (key: string) => counter.hit(key);
    const firstRefusals = this.firstRefusals(group);
    return (req: Request, res: Response, next: NextFunction) => {
      const key = callerKey(req.ip ?? 'unknown');
      if (counter.peek(key) >= limit) {
        return this.refuse(group, firstRefusals, req, res);
      }
      allowed(group);
      const arrived = refusedOnArrival(req);
      if (arrived) count(key);
      // The window it was counted in, to take it back from that one only.
      const window = counter.windowEnd(key);
      res.once('close', () => {
        Promise.resolve()
          .then(() => isRefusal(req, res))
          .then(
            (refused) => {
              if (!arrived && refused) count(key);
              // Counted on arrival but answered otherwise (its body was refused, 400 or 413,
              // before sign-in was checked): not a refusal for sign-in after all (REQ-LIM-006).
              if (arrived && !refused) counter.undo(key, window);
            },
            () => undefined,
          );
      });
      next();
    };
  }

  private async isWebsite(req: Request): Promise<boolean> {
    const sent = req.headers[WEBSITE_KEY_HEADER];
    if (typeof sent !== 'string' || !sent || !this.websiteKey) return false;
    const key = await this.websiteKey();
    return !!key && sameKey(sent, key);
  }

  /**
   * Answers a refused request with the generic error. When its line is written (every refusal,
   * or only the first in its window: {@link FirstRefusals}), the body is read first with the
   * app's own parsers, so the line shows what the person was attempting (the long text rule:
   * in full on a rate limit); a body they can't read is left out. Later refusals are answered
   * without reading anything.
   */
  private refuse(
    group: RateLimitGroup,
    firstRefusals: FirstRefusals | undefined,
    req: Request,
    res: Response,
  ): void {
    refused(group);
    const logged = firstRefusals?.mark(callerKey(req.ip ?? 'unknown')) ?? true;
    if (!logged || !this.parsers) return sendServerError(res);
    readBody(this.parsers, req, res, () => sendServerError(res));
  }

  /** Which of a group's refusals are logged, for a group with `refusalLog: 'first'`. */
  private firstRefusals(group: RateLimitGroup): FirstRefusals | undefined {
    const { windowMs, refusalLog }: RateLimit = RATE_LIMITS[group];
    return refusalLog === 'first'
      ? new FirstRefusals(windowMs, this.now)
      : undefined;
  }

  private create(group: RateLimitGroup): RequestHandler {
    if (!this.active) return (_req, _res, next) => next();
    const { limit, windowMs }: RateLimit = RATE_LIMITS[group];
    const firstRefusals = this.firstRefusals(group);
    const options: Partial<Options> = {
      windowMs,
      limit,
      store: new SlidingWindowStore(windowMs, this.now),
      // Nothing that reveals the limit.
      standardHeaders: false,
      legacyHeaders: false,
      keyGenerator: (req) =>
        group === 'website' ? 'website' : callerKey(req.ip ?? 'unknown'),
      handler: (req, res) => this.refuse(group, firstRefusals, req, res),
    };
    const limiter = rateLimit(options);
    return (req, res, next) => {
      allowed(group);
      return limiter(req, res, next);
    };
  }
}

const FROM_WEBSITE = new WeakSet<Request>();

/**
 * Whether api-public-read's `publicReads()` found the request carrying the right website key:
 * a call from web's own server, never a visitor's browser. Web writes the search event
 * for searches its visitors make (with the visitor's address), so api-public-read doesn't
 * write a second one for these calls.
 */
export const fromWebsite = (req: Request): boolean => FROM_WEBSITE.has(req);

/** On the request's event: this group let the request through (a later refusal replaces it). */
function allowed(group: RateLimitGroup): void {
  currentEvent()?.set({ rate_limit: { group, decision: 'allowed' } });
}

/** On the request's event: refused by this group's limit (the caller sees a plain 500). */
function refused(group: RateLimitGroup): void {
  currentEvent()
    ?.set({ rate_limit: { group, decision: 'refused' } })
    .setOutcome('rate_limited', { force: true });
}

/** Constant-time comparison of two keys of any length (their SHA-256 digests). */
function sameKey(a: string, b: string): boolean {
  const digest = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}

/**
 * Rate limiting for an API: import `RateLimitModule.forRoot()` once in the app module; then
 * attach groups in the app module's `configure` (see {@link RateLimits}), then its
 * `bodyParsers()`. The APIs give `bodyParsers`, their parsers' options; api-public-read also gives
 * `websiteKey`, how to read the website key.
 */
@Global()
@Module({})
export class RateLimitModule {
  static forRoot({
    websiteKey,
    bodyParsers: parsers,
  }: {
    websiteKey?: {
      inject?: FactoryProvider['inject'];
      useFactory: (...deps: never[]) => WebsiteKey;
    };
    /** The app's body parser options, for `RateLimits.bodyParsers()` (body-parsers.ts). */
    bodyParsers?: BodyParserOptions;
  } = {}): DynamicModule {
    return {
      module: RateLimitModule,
      providers: [
        RateLimits,
        // Defaults the rate-limit tests replace (overrideProvider): limits on where Cloud Run
        // runs the service, the real clock, and no website key.
        { provide: RATE_LIMITS_ACTIVE, useFactory: () => rateLimitsActive() },
        { provide: RATE_LIMIT_CLOCK, useValue: () => Date.now() },
        { provide: BODY_PARSERS, useValue: parsers ?? null },
        websiteKey
          ? {
              provide: WEBSITE_KEY,
              inject: websiteKey.inject ?? [],
              useFactory: websiteKey.useFactory,
            }
          : { provide: WEBSITE_KEY, useValue: async () => undefined },
      ],
      exports: [RateLimits],
    };
  }
}

/** For `forRoutes`: one route of a controller, when it needs a group of its own on top. */
export const route = (
  path: string,
  method: RequestMethod,
): { path: string; method: RequestMethod } => ({ path, method });
