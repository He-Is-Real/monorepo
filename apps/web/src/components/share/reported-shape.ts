import { useEffect, useState } from 'react';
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
 * The video's shape as our video host reports it, read again every few seconds while `waiting`,
 * until it's known (REQ-SHR-090). A failed read is tried again at the next turn.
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
  const key = `${draftId} ${replaced}`;
  useEffect(() => {
    if (!waiting || !draftId) return;
    const id = draftId;
    let live = true;
    const timer = window.setInterval(() => {
      calls
        .story(id)
        .then((s) => {
          const shape = hostedShape(s);
          if (live && shape) setReported({ key, shape });
        })
        .catch(() => undefined);
    }, SHAPE_READ_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [calls, draftId, key, waiting]);
  return reported?.key === key ? reported.shape : null;
}
