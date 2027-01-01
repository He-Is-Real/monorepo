import { MAX_TRIES } from '@heisreal/logging';
import { note, timeExternal } from '@heisreal/logging/event';
import type { SecretsService } from '@heisreal/secrets';
import { type RatingRequest, type Scores, scoresIn } from './questions';
import { fields } from './rating-job';

/**
 * OpenRouter, the one way to the AI check's model (TypeSafe's Jev). Nothing else calls it, and its
 * words never reach a log or the database: an error's message can quote the story.
 */
export const OPENROUTER = Symbol('OPENROUTER');

const DECISIONS = 'https://openrouter.ai/api/v1/decisions';
const TIMEOUT_MS = 30_000;
/** The waits before the second and the third try. */
const WAITS_MS = [2_000, 8_000];
const LONGEST_WAIT_MS = 15_000;
/** How long the key read from Secret Manager is used before it is read again. */
const SECRET_MAX_AGE_MS = 5 * 60_000;

/** Why there are no scores (`storyRating.error`). */
export type RatingError =
  /** The month's limit on the key or the workspace is spent. */
  | 'paused'
  /** The account is empty. */
  | 'no_credit'
  /** No usable connection in {@link MAX_TRIES} tries. */
  | 'unavailable'
  /** OpenRouter won't do it: a bad request, a refused key, a model it may not use. */
  | 'refused'
  | 'bad_answer'
  | 'wrong_model'
  /** The configuration names a model we have no release for. */
  | 'model_unknown';

export interface Asked {
  result: Scores | RatingError;
  tries: number;
  /** All tries and the waits between them, not the wait for a free place. */
  tookMs: number;
}

export interface OpenRouterOptions {
  key: () => Promise<string>;
  /** How many calls run at once; the rest wait. */
  concurrency: number;
  fetch?: typeof fetch;
  wait?: (ms: number) => Promise<void>;
}

/** One try: its end, or `again`, after OpenRouter's own wait when it gave one. */
type Try = { result: Scores | RatingError } | { again: true; afterMs?: number };

export class OpenRouter {
  private readonly places: Places;
  private readonly fetch: typeof fetch;
  private readonly wait: (ms: number) => Promise<void>;

  constructor(private readonly options: OpenRouterOptions) {
    this.places = new Places(options.concurrency);
    this.fetch = options.fetch ?? fetch;
    this.wait =
      options.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  }

  /** Asks up to three times; never throws. A story holds its place for all of its tries. */
  ask(request: RatingRequest): Promise<Asked> {
    return this.places.run(async () => {
      const start = Date.now();
      for (let tries = 1; ; tries++) {
        const answer = await this.tryOnce(request);
        const last = !('again' in answer);
        if (last || tries === MAX_TRIES) {
          const result = last ? answer.result : 'unavailable';
          return { result, tries, tookMs: Date.now() - start };
        }
        await this.wait(
          Math.min(answer.afterMs ?? WAITS_MS[tries - 1], LONGEST_WAIT_MS),
        );
      }
    });
  }

  private async tryOnce(request: RatingRequest): Promise<Try> {
    try {
      const key = await this.options.key();
      const { status, body, retryAfter } = await timeExternal(
        'openrouter',
        async () => {
          const res = await this.fetch(DECISIONS, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${key}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify(request),
            redirect: 'error',
            signal: AbortSignal.timeout(TIMEOUT_MS),
          });
          return {
            status: res.status,
            retryAfter: res.headers.get('retry-after'),
            // A 200 that stalls or breaks off throws here, so it is tried again. An error that does
            // is known by its status.
            body: parsed(
              await res.text().catch((err: unknown) => {
                if (res.ok) throw err;
                return '';
              }),
            ),
          };
        },
        'POST',
      );
      const error = fields(body)['error'];
      if (status === 200 && error === undefined) {
        noteUsage(body, request.model);
        return { result: scoresIn(body, request) };
      }
      // An error can also come inside a 200, with its own code.
      const code = status === 200 ? fields(error)['code'] : status;
      return refusal(code, limitOf(error), retryAfter);
    } catch {
      // No connection, no answer in time, or no key to call with.
      return { again: true };
    }
  }
}

/** A whole body's JSON; undefined when it isn't any. */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** https://openrouter.ai/docs/api_reference/limits: which limit refused the call. */
const limitOf = (error: unknown) =>
  fields(fields(error)['metadata'])['limit_source'];

const MONTH_SPENT: ReadonlySet<unknown> = new Set([
  'openrouter_key_limit',
  'openrouter_workspace_budget',
  'openrouter_guardrail_budget',
]);
const MAY_PASS: ReadonlySet<unknown> = new Set([408, 429]);

function refusal(
  code: unknown,
  limit: unknown,
  retryAfter: string | null,
): Try {
  if (MAY_PASS.has(code) || (typeof code === 'number' && code >= 500)) {
    return again(retryAfter);
  }
  if (code === 402 || code === 403) {
    if (MONTH_SPENT.has(limit)) return { result: 'paused' };
    if (limit === 'openrouter_in_flight_budget') return again(retryAfter);
    if (code === 402) return { result: 'no_credit' };
  }
  return { result: 'refused' };
}

function again(retryAfter: string | null): Try {
  const seconds = Number(retryAfter ?? NaN);
  return seconds >= 0
    ? { again: true, afterMs: seconds * 1000 }
    : { again: true };
}

/**
 * What the call read and cost, and whether the model asked for answered, on the job's event. Any
 * other name is only `other`: an answer could hold anything there, the story's words included.
 */
function noteUsage(body: unknown, asked: string): void {
  const { model, usage } = fields(body);
  const { input_tokens, cost } = fields(usage);
  note(
    {
      rating: {
        model: model === asked ? asked : 'other',
        input_tokens:
          typeof input_tokens === 'number' ? input_tokens : undefined,
        cost_usd: typeof cost === 'number' ? cost : undefined,
      },
    },
    { severity: 'INFO', message: 'The AI check answered' },
  );
}

/** At most `free` pieces of work at once, the rest in turn. */
class Places {
  private readonly waiting: (() => void)[] = [];

  constructor(private free: number) {}

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--;
    else await new Promise<void>((next) => this.waiting.push(next));
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.free++;
    }
  }
}

/** The real one: its key is read at the first call, never at start-up. */
export function openRouterFromEnv(
  secrets: SecretsService,
  env: Record<string, string | undefined> = process.env,
): OpenRouter {
  const secret = env['OPENROUTER_API_KEY_SECRET'] || 'openrouter-ai-check-key';
  const concurrency = Number(env['AI_CHECK_CONCURRENCY'] || 4);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 20) {
    throw new Error('AI_CHECK_CONCURRENCY must be 1 to 20');
  }
  return new OpenRouter({
    concurrency,
    key: async () =>
      (
        await secrets.get(secret, 'latest', { maxAgeMs: SECRET_MAX_AGE_MS })
      ).trim(),
  });
}
