/**
 * The result writer (apps/workflow on Cloud Run): the worker calls it directly, signed in as the
 * media-worker Google account. Cloud Run checks the Google ID token (audience = the writer's
 * URL) and refuses anyone without run.invoker before the request reaches the writer.
 */

import { currentEvent } from '@heisreal/logging/event';

/**
 * A cold start of the writer, up to 20 seconds of its own calls to Bunny (a video's picture,
 * apps/workflow video-picture.ts), then its database transactions.
 */
const TIMEOUT_MS = 50_000;

/** Each carries the job's video id; the writer refuses a call naming another video (400). */
export type WriterCall =
  | { route: 'answer'; jobId: string; body: { videoId: string } }
  | { route: 'failed'; jobId: string; body: { videoId: string; code: string } }
  | { route: 'upload-pass'; jobId: string; body: { videoId: string } }
  | {
      route: 'sound-link';
      jobId: string;
      body: { videoId: string; height: number };
    }
  | {
      route: 'transcript';
      jobId: string;
      body: {
        videoId: string;
        language: string;
        paragraphs: { startMs: number; text: string }[];
        captions: string;
      };
    }
  | {
      route: 'rendered';
      jobId: string;
      body: {
        videoId: string;
        renderVideoId: string;
        picture: string | null;
        sizeBytes: number;
      };
    };

/**
 * The writer's HTTP reply, or why there is none: `unreachable` (network, timeout) or `no_token`
 * (Google wouldn't give us an ID token).
 */
export type WriterReply =
  { status: number; body: unknown } | 'unreachable' | 'no_token';

export type Writer = (call: WriterCall) => Promise<WriterReply>;

export function httpWriter(
  baseUrl: string,
  /** A Google ID token for the writer's URL, as media-worker. */
  idToken: () => Promise<string>,
  fetcher: typeof fetch = fetch,
): Writer {
  const base = baseUrl.replace(/\/+$/, '');
  return async (call) => {
    let token: string;
    try {
      token = await idToken();
    } catch {
      return 'no_token';
    }
    // The job's trace id, so the writer's event joins the worker's, and its span is a
    // child of the job's span.
    const event = currentEvent();
    let res: Response;
    try {
      res = await fetcher(`${base}/v1/media-jobs/${call.jobId}/${call.route}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(event ? { traceparent: event.traceparent() } : {}),
        },
        body: JSON.stringify(call.body),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return 'unreachable';
    }
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      // A reply that isn't JSON (Cloud Run's own 403 page, say): only its status counts.
    }
    return { status: res.status, body };
  };
}

/** Whether the writer answered with `status`. */
export function isStatus(
  reply: WriterReply,
  status: number,
): reply is { status: number; body: unknown } {
  return typeof reply === 'object' && reply.status === status;
}

/** The reply's status for the log, or why there was none. */
export const statusOf = (reply: WriterReply) =>
  typeof reply === 'object' ? reply.status : reply;
