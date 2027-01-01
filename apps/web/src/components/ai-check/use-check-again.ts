'use client';

import { type ReactNode, useEffect, useState } from 'react';
import { emptyAnswer } from '@/components/admin/staff-problem';
import { moderationProblem } from '@/components/moderation/moderation-api';
import { type ApiUser, ApiUserProblem } from '@/lib/api-user';
import type { RatingRun, StoryAiCheck } from './ai-check-api';

/** How often the card looks again while a rating is on its way, and for how long. */
const LOOK_MS = 5_000;
const GIVE_UP_MS = 10 * 60_000;

/**
 * "Check again with AI": one press asks for one rating and waits for it, so the button can't start
 * two. While a rating is on its way (asked for here, or the story is queued), it looks every few
 * seconds, for 10 minutes at most, however slow the reads are. While the page is hidden it runs no
 * timer.
 */
export function useCheckAgain(
  id: string,
  check: StoryAiCheck | undefined,
  client: ApiUser,
  look: () => Promise<void>,
) {
  /** The rating asked for here: its id once api-admin has said it. */
  const [asked, setAsked] = useState<'sending' | { ratingId: string } | null>(
    null,
  );
  const [problem, setProblem] = useState<ReactNode>(null);
  const [gaveUp, setGaveUp] = useState(false);
  const arrived =
    asked && asked !== 'sending'
      ? check?.runs.find((r) => r.id === asked.ratingId)
      : undefined;
  const waiting = !!asked && !arrived && !gaveUp;
  const expecting =
    (waiting && asked !== 'sending') || (check?.state === 'queued' && !gaveUp);

  useEffect(() => {
    if (!expecting) return;
    const until = Date.now() + GIVE_UP_MS;
    let looking: ReturnType<typeof setTimeout> | undefined;
    let ending: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const pause = () => {
      clearTimeout(looking);
      clearTimeout(ending);
    };
    // The next look waits for this one's answer, so a slow connection never piles them up.
    const next = () => {
      clearTimeout(looking);
      if (stopped || document.visibilityState !== 'visible') return;
      looking = setTimeout(() => void look().then(next), LOOK_MS);
    };
    // Back in view, the page itself reads the story at once; the 10 minutes went on meanwhile.
    const run = () => {
      pause();
      if (document.visibilityState !== 'visible') return;
      ending = setTimeout(() => setGaveUp(true), until - Date.now());
      next();
    };
    run();
    document.addEventListener('visibilitychange', run);
    return () => {
      stopped = true;
      pause();
      document.removeEventListener('visibilitychange', run);
    };
  }, [expecting, look]);

  async function ask() {
    setAsked('sending');
    setProblem(null);
    setGaveUp(false);
    try {
      const { data, reference } = await client.command<{ ratingId: string }>(
        `/v1/moderation/stories/${encodeURIComponent(id)}/ai-check`,
        { method: 'POST' },
      );
      if (!data) throw emptyAnswer(reference);
      setAsked(data);
    } catch (err) {
      setAsked(null);
      setProblem(
        err instanceof ApiUserProblem && err.status === 404
          ? 'This story is no longer here. It may have been deleted.'
          : moderationProblem(err, 'The story couldn’t be checked again.'),
      );
      // A refusal means the card shows something that is no longer so.
      if (err instanceof ApiUserProblem && err.status === 409) void look();
    }
  }

  const news = newsOf(waiting, !!asked && gaveUp, arrived);
  return { waiting, problem, news, ask: () => void ask() };
}

/** What the card says of the rating asked for on this page. */
function newsOf(
  waiting: boolean,
  gaveUp: boolean,
  arrived: RatingRun | undefined,
): string {
  if (waiting)
    return 'The rating usually takes under a minute. This page refreshes itself.';
  if (arrived)
    return arrived.main === null
      ? 'The new rating couldn’t be made.'
      : `The new rating is in: ${arrived.main}%.`;
  return gaveUp
    ? 'No rating has come back after 10 minutes. You can check again.'
    : '';
}
