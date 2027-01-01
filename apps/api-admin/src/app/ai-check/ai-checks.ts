import {
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ProblemException } from '@heisreal/http';
import { currentEvent, note } from '@heisreal/logging/event';
import {
  mayRate,
  newRatingId,
  publishRatingJobs,
  RATING_QUEUE,
  type RatingJob,
  type RatingQueue,
  type RatingSubject,
} from '@heisreal/rating-queue';
import { ChecksStore } from './checks.store';
import { type ConfigRow, RatingConfigsStore } from './rating-configs.store';
import { TestStoriesStore } from './test-stories.store';

const conflict = (code: string, detail: string) =>
  new ProblemException(HttpStatus.CONFLICT, code, 'Conflict', detail);

/**
 * Asks for ratings: "Check again" on a story, one put back in the queue, an Admin's check of one story, and a test run.
 * Each answers at once; the rating job writes the ratings later.
 */
@Injectable()
export class AiChecks {
  constructor(
    private readonly store: ChecksStore,
    private readonly configs: RatingConfigsStore,
    private readonly tests: TestStoriesStore,
    @Inject(RATING_QUEUE) private readonly queue: RatingQueue,
  ) {}

  /** Whether stories people sent are rated at all (`AI_CHECK`). */
  get ratesStories(): boolean {
    return mayRate(this.queue.mode, 'story');
  }

  /** "Check again with AI": one story, with the version in use. */
  async again(id: string): Promise<{ ratingId: string }> {
    const subject = { kind: 'story', id } as const;
    const found = await this.store.subject(subject);
    if (!found) throw new NotFoundException();
    this.requireOn('story');
    const live = await this.configs.inUse();
    if (!live) {
      throw conflict(
        'no_configuration',
        'No AI check configuration has been saved yet.',
      );
    }
    requireWords(found.transcript);
    return this.ask(subject, live.id);
  }

  /**
   * A story a Moderator put back in "Waiting for review": its rating starts afresh, as when it is
   * sent. Not before its words are ready: a transcript still to come asks for one itself. Nor when the
   * same write sent it back to its owner, its file being unusable. Call it after the commit; it never throws, and staff can ask once more with "Check again".
   */
  async reenteredReview(id: string): Promise<void> {
    if (!this.ratesStories) return;
    const subject = { kind: 'story', id } as const;
    try {
      const found = await this.store.subject(subject);
      if (!found?.waiting || found.transcript) return;
    } catch {
      note(
        { rating: { unsent_count: 1 } },
        {
          severity: 'WARNING',
          message: "Couldn't ask the AI check for a rating",
        },
      );
      return;
    }
    await publishRatingJobs(this.queue, [{ ratingId: newRatingId(), subject }]);
  }

  /** One story or test story, with the version in use or a draft. */
  async check(
    configId: string,
    subject: RatingSubject,
  ): Promise<{ ratingId: string }> {
    const config = await this.config(configId);
    const found = await this.store.subject(subject);
    if (!found) throw new NotFoundException();
    this.requireOn(subject.kind);
    if (config.version && config.id !== (await this.configs.inUse())?.id) {
      throw conflict(
        'not_current',
        'An earlier version can’t be checked: use the version in use, or a draft.',
      );
    }
    requireWords(found.transcript);
    return this.ask(subject, config.id);
  }

  /** Every working test story, or every one held back for the final check, with a configuration. */
  async test(
    configId: string,
    set: 'working' | 'heldBack',
  ): Promise<{ startedAt: string; total: number }> {
    const config = await this.config(configId);
    this.requireOn('testStory');
    const results = await this.tests.results(config.id, true);
    const last = set === 'working' ? results?.run : results?.finalCheck?.run;
    if (last && !last.finished) {
      throw conflict(
        'test_run_in_progress',
        'This test is still running: its results are on their way.',
      );
    }
    const stories = await this.store.testStories(set === 'heldBack');
    // One moment for them all: their ids share it, which is how the run is found again.
    const at = new Date();
    await this.publish(
      stories.map((id) => ({
        ratingId: newRatingId(at),
        subject: { kind: 'testStory', id },
        configId: config.id,
      })),
    );
    return { startedAt: at.toISOString(), total: stories.length };
  }

  private async config(id: string): Promise<ConfigRow> {
    const config = await this.configs.byId(id, true);
    if (!config) throw new NotFoundException();
    return config;
  }

  private requireOn(kind: RatingSubject['kind']): void {
    if (!mayRate(this.queue.mode, kind)) {
      throw conflict('ai_check_off', 'The AI check is off.');
    }
  }

  private async ask(
    subject: RatingSubject,
    configId: string,
  ): Promise<{ ratingId: string }> {
    const ratingId = newRatingId();
    await this.publish([{ ratingId, subject, configId }]);
    return { ratingId };
  }

  /** Fails when none could be sent: the person is waiting, and can press again. */
  private async publish(jobs: RatingJob[]): Promise<void> {
    currentEvent()?.set({ action: 'ai_check.ask' });
    const sent = await publishRatingJobs(this.queue, jobs);
    if (jobs.length > 0 && sent === 0) {
      throw new Error('The AI check’s queue took no request');
    }
  }
}

function requireWords(transcript: 'coming' | 'unavailable' | null | undefined) {
  if (transcript === 'coming') {
    throw conflict(
      'transcript_not_ready',
      'The story’s transcript is still being made.',
    );
  }
  if (transcript === 'unavailable') {
    throw conflict(
      'transcript_unavailable',
      'The story’s transcript couldn’t be made, so there are no words to check.',
    );
  }
}
