import { useEffect, useState } from 'react';
import { ApiUserProblem, ApiUserUnavailable } from '@/lib/api-user';
import type { MyStory, ShareApi } from './share-api';

export type Shape = { width: number; height: number };

/** The video's shape as our video host reports it on the story, once it's known. */
export const hostedShape = (story: MyStory | null): Shape | null => {
  const hosted = story?.media[0];
  return hosted?.width && hosted.height
    ? { width: hosted.width, height: hosted.height }
    : null;
};

/** How often the story is read again while a thumbnail waits for our video host's shape. */
export const SHAPE_READ_MS = 10_000;

/**
 * Whether a failed read is worth trying again: no answer, an answer that couldn't be read, or a
 * 5xx (the database restarting included), as the draft tells them apart. Any other refusal (the
 * draft gone, not theirs, signed out) won't change by asking again.
 */
const passing = (err: unknown) =>
  err instanceof ApiUserUnavailable ||
  (err instanceof ApiUserProblem && err.status >= 500);

/**
 * The video's shape as our video host reports it, read again while `waiting` until it's known
 * (REQ-SHR-090). The next read is set for `SHAPE_READ_MS` after the last one answers, so a slow
 * answer is never overlapped. A passing failure is tried again then; a lasting refusal stops the
 * reads, and the draft's own saves and reads say what's wrong.
 */
export function useReportedShape(
  calls: ShareApi,
  draftId: string | null,
  /** Steps with each new video: a shape read for the one before doesn't count. */
  replaced: number,
  waiting: boolean,
) {
  const [reported, setReported] = useState<{
    key: string;
    shape: Shape;
  } | null>(null);
  /** The video whose reads a lasting refusal stopped. */
  const [refused, setRefused] = useState<string | null>(null);
  const key = `${draftId} ${replaced}`;
  const known = reported?.key === key ? reported.shape : null;
  const reading = waiting && !!draftId && !known && refused !== key;
  useEffect(() => {
    if (!reading || !draftId) return;
    const id = draftId;
    let live = true;
    let timer: number | undefined;
    const later = () => {
      timer = window.setTimeout(read, SHAPE_READ_MS);
    };
    const read = () => {
      calls.story(id).then(
        (s) => {
          if (!live) return;
          const shape = hostedShape(s);
          if (shape) setReported({ key, shape });
          else later();
        },
        (err: unknown) => {
          if (!live) return;
          if (passing(err)) later();
          else setRefused(key);
        },
      );
    };
    later();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [calls, draftId, key, reading]);
  return known;
}
