import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { SURREAL } from '@heisreal/database';
import { MAX_TRIES } from '@heisreal/logging';
import { currentEvent, writeRetryLimit } from '@heisreal/logging/event';
import {
  mayRate,
  openRouterRelease,
  RATING_QUEUE,
  type RatingJob,
  type RatingQueue,
} from '@heisreal/rating-queue';
import type { Surreal } from 'surrealdb';
import { type Asked, OPENROUTER, type OpenRouter } from './openrouter';
import { requestFor } from './questions';
import { pushedJob } from './rating-job';
import { readConfig, readSubject, storeRating } from './rating.store';

/** How many finished ratings' ids are remembered, to spare a second call for a repeated message. */
const REMEMBERED = 1_000;

/**
 * The AI check's rating job (worker.yaml `RatingJob`), pushed by Pub/Sub from `rating-jobs`. Cloud
 * Run is the gate: only the push subscription's account and the media worker may call this service
 * (infra/terraform/modules/gcp/media.tf). `204` takes the message, whatever came of it; only an
 * error of ours or the database being away (`5xx`) has Pub/Sub bring it again.
 */
@Controller('v1/rating-jobs')
export class RatingJobsController {
  /**
   * Each rating asked for lately. A message that comes again while the first is still at work waits
   * for it, so its call isn't made twice; the service runs as one copy.
   */
  private readonly asked = new Map<string, Promise<void>>();

  constructor(
    @Inject(SURREAL) private readonly db: Surreal,
    @Inject(RATING_QUEUE) private readonly queue: RatingQueue,
    @Inject(OPENROUTER) private readonly ai: OpenRouter,
  ) {}

  @Post()
  @HttpCode(204)
  async rate(@Body() body: unknown): Promise<void> {
    const job = pushedJob(body);
    if (!job) return failed('malformed');
    currentEvent()?.set({
      action:
        job.subject.kind === 'story' ? 'rating.story' : 'rating.test_story',
      job: { name: 'rating', id: job.ratingId },
      story: { id: job.subject.id },
    });
    if (!mayRate(this.queue.mode, job.subject.kind)) return ended('off');
    const first = this.asked.get(job.ratingId);
    if (first) {
      ended('repeat');
      return first;
    }
    const work = this.make(job);
    this.remember(job.ratingId, work);
    return work;
  }

  private remember(id: string, work: Promise<void>): void {
    this.asked.set(id, work);
    // One that broke is made afresh when its message comes again.
    work.catch(() => this.asked.delete(id));
    if (this.asked.size > REMEMBERED) {
      this.asked.delete(this.asked.keys().next().value as string);
    }
  }

  private async make({ ratingId, subject, configId }: RatingJob) {
    const story = await readSubject(this.db, subject);
    // A recording without a transcript is asked for again once it has one (transcribe.ts).
    if (typeof story === 'string') return ended(story);
    const config = await readConfig(this.db, configId);
    if (!config) return failed('no_configuration');
    currentEvent()?.set({ rating: { config_id: config.id } });
    const release = openRouterRelease(config.model);
    const asked: Asked = release
      ? await this.ai.ask(requestFor(release, story, config))
      : { result: 'model_unknown', tries: 0, tookMs: 0 };
    const stored = await storeRating(this.db, {
      id: ratingId,
      subject,
      file: story.file,
      config: config.id,
      result: asked.result,
      tookMs: asked.tookMs,
    });
    if (stored !== 'stored') return ended(stored);
    return report(ratingId, asked);
  }
}

/** How a stored rating ended, on the job's event: an error but for `paused`, which is expected. */
function report(id: string, { result, tries }: Asked): void {
  currentEvent()?.set({ retry: { tries } });
  if (typeof result !== 'string') return ended('rated');
  if (result === 'paused') {
    currentEvent()?.setOutcome('rate_limited');
    return ended(result);
  }
  if (result === 'unavailable') {
    writeRetryLimit({ what: 'rating', id, tries: MAX_TRIES, then: 'gave_up' });
  }
  return failed(result);
}

const ended = (result: string): void => {
  currentEvent()?.set({ job: { name: 'rating', result } });
};
const failed = (code: string): void => {
  ended(code);
  currentEvent()?.fail({ type: 'RatingFailed', code });
};
