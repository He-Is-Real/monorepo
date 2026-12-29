'use client';

import { problemText } from '@/lib/try-again-later';
import { ErrorReference } from '@/components/errors/error-reference';
import { plainProblem } from '@/components/errors/problem';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef } from 'react';
import {
  Button,
  headingVariants,
  Notice,
  Quiet,
  Text,
  TextLink,
} from '@heisreal/web-ui';
import {
  type ApiUser,
  ApiUserProblem,
  ApiUserUnavailable,
  StaleVersion,
} from '@/lib/api-user';
import type { FileLimits } from '@/components/share/media-file';
import type { SubmissionLimits } from '@/components/share/share-api';
import { forgetStory } from '@/components/share/draft-storage';
import { signInHref } from '@/lib/return-path';
import { TRY_AGAIN_LATER } from '@/lib/try-again-later';
import { useOwnData, useOwnNotice } from './use-own-data';
import { type Command, type MyStoryRow, StoryRow } from './my-story-row';

/** A person has few stories (the weekly limit); a bound in case. */
const MAX_PAGES = 10;

/** The person's stories. */
interface Mine {
  stories: MyStoryRow[];
  /** Their own upload limits, read only when a story's words name one; null if they can't be. */
  limits: FileLimits | null;
}

async function readMine(api: ApiUser): Promise<Mine> {
  const stories = await readAll(api);
  const named = stories.some(
    (s) =>
      s.mediaProblem === 'unusable' &&
      (s.unusableReason === 'too_big' || s.unusableReason === 'too_long'),
  );
  return { stories, limits: named ? await readLimits(api) : null };
}

/** The list shows without them, so a failed read only leaves the limit out of the words. */
async function readLimits(api: ApiUser): Promise<FileLimits | null> {
  try {
    const { data } = await api.get<SubmissionLimits>('/v1/account/limits');
    return data?.uploads ?? null;
  } catch {
    return null;
  }
}

async function readAll(api: ApiUser): Promise<MyStoryRow[]> {
  const all: MyStoryRow[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query: string = cursor
      ? `?limit=50&cursor=${encodeURIComponent(cursor)}`
      : '?limit=50';
    const { data } = await api.get<{
      data: MyStoryRow[];
      nextCursor: string | null;
    }>(`/v1/account/stories${query}`);
    if (!data) throw new ApiUserUnavailable('No answer');
    all.push(...data.data);
    cursor = data.nextCursor;
    if (!cursor) break;
  }
  return all;
}

/**
 * "My submissions" (M2 plan PR 8): the person's stories with their status, a moderator's
 * feedback when there is some, and what they can do with each: preview it as others will see it
 * (M3 plan PR 2; a published one is viewed on the site instead), continue a story being edited (a
 * draft shows when it goes if left untouched), Edit one waiting for review, published or not on
 * the site right now (it is taken down at once, then opens in the share flow), and
 * Delete any of them after one "This can't be undone" question; and whether the person
 * allowed it to be shared on social media (plan 4e: chosen once, at the end of its upload; read
 * only here).
 * Filled in by the browser from api-user, with its space kept while it loads.
 */
export function MySubmissions() {
  const own = useOwnData(readMine);
  const { notice, say } = useOwnNotice<string>();
  const heading = useRef<HTMLHeadingElement>(null);
  const router = useRouter();

  const run = async (
    owner: string,
    story: MyStoryRow,
    command: Command,
  ): Promise<React.ReactNode> => {
    const api = own.api(owner);
    if (!api) return 'You’ve signed out. Sign in again to do this.';
    const id = encodeURIComponent(story.id);
    try {
      const { status } = await api.command(
        command === 'delete' ? `/v1/stories/${id}` : `/v1/stories/${id}/edit`,
        {
          method: command === 'delete' ? 'DELETE' : 'POST',
          version: story.version,
        },
      );
      if (command === 'delete') {
        // Only our server's own answer to a deletion confirms it: any other success can come from
        // a fault in between, with the story and its unsaved words still there to lose.
        if (status !== 204)
          throw new ApiUserUnavailable('api-user answered without deleting');
        forgetStory(owner, story.id);
      }
    } catch (err) {
      const now = await own.reload(owner);
      // Not there (an earlier try whose answer was lost, or a fault): deleted only if the list
      // says so too. Its unsaved words stay.
      const gone =
        command === 'delete' &&
        err instanceof ApiUserProblem &&
        err.status === 404 &&
        now?.stories.every((s) => s.id !== story.id);
      if (!gone) {
        if (err instanceof StaleVersion)
          return 'This story changed since the page loaded. It’s up to date now: check it, then try again.';
        return plainProblem(err, TRY_AGAIN_LATER);
      }
    }
    if (command === 'edit') {
      // Taken down: it opens in the share flow, where everything can change.
      router.push(`/share?draft=${id}`);
      return null;
    }
    say(owner, `“${story.title}” is deleted.`);
    await own.reload(owner);
    heading.current?.focus();
    return null;
  };

  const { state } = own;
  let body: React.ReactNode;
  if (state.status === 'signed-out') {
    body = (
      <Text size="inherit" tone="quiet">
        <TextLink href={signInHref('/account')} touch>
          Sign in
        </TextLink>{' '}
        to see the stories you’ve shared.
      </Text>
    );
  } else if (state.status === 'loading') {
    body = (
      <div data-submissions-loading="" aria-busy="true" className="min-h-48">
        <p className="sr-only" role="status">
          Loading your stories…
        </p>
      </div>
    );
  } else if (state.status === 'failed') {
    body = (
      <div className="min-h-48">
        <Text role="alert" size="inherit" tone="quiet">
          {problemText(state.noAnswer)}
        </Text>
        <ErrorReference reference={state.reference} className="mt-1 mb-4" />
        <Button
          variant="outline"
          wrap
          onClick={() => own.reload(state.owner, false)}
        >
          Try again
        </Button>
      </div>
    );
  } else if (state.data.stories.length === 0) {
    body = (
      <Quiet as="p" data-submissions-empty="">
        You haven’t shared a story yet. When you do, you’ll see it here, with
        where it is in review.
      </Quiet>
    );
  } else {
    body = (
      <ul data-submissions="" className="flex flex-col gap-4">
        {state.data.stories.map((story) => (
          <StoryRow
            key={story.id}
            story={story}
            limits={state.data.limits}
            onCommand={(command) => run(state.owner, story, command)}
          />
        ))}
      </ul>
    );
  }

  return (
    <section aria-labelledby="my-submissions" className="mb-12">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        {/* Heading's look on the h2 itself: focus moves to it (a ref). */}
        <h2
          id="my-submissions"
          ref={heading}
          tabIndex={-1}
          className={headingVariants({
            size: 'section',
            className: 'outline-none',
          })}
        >
          My submissions
        </h2>
        <Button asChild variant="outline" wrap>
          <Link href="/share">New story</Link>
        </Button>
      </div>
      {/* The live region stays in the page; the notice appears inside it. */}
      <div data-notice="" role="status" className="mb-4 empty:hidden">
        {notice && (
          <Notice kind="success" as="p">
            {notice}
          </Notice>
        )}
      </div>
      {body}
    </section>
  );
}
