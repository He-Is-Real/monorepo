import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { traceFromId } from '@heisreal/logging/event';
import { type Delivery, handleJob, type JobDeps } from './worker';
import { jobEvent } from './job-event';

/**
 * The worker's side of Dapr's Pub/Sub building block (nothing else of Dapr). Dapr's sidecar
 * pulls `media-jobs` through the media-worker subscription (and, with transcription on,
 * `transcribe-jobs` through its own, TC9) and posts each message here; our reply tells it to ack
 * (SUCCESS, DROP) or nack (RETRY) the message (https://docs.dapr.io/reference/api/pubsub_api/).
 * It listens on 127.0.0.1 only: nothing can reach Joel's machine from outside.
 */
export const ROUTE = '/media-jobs';
export const TRANSCRIBE_ROUTE = '/transcribe-jobs';
/** A job is a few ids; anything much bigger isn't one. */
const MAX_BODY = 64 * 1024;

/**
 * One topic as Dapr asks for it: its component (dapr/components/, dapr/transcribe/) has the
 * topic's name. Raw payload: api-user, the result writer and housekeeping publish plain JSON,
 * not CloudEvents (worker.yaml), so Dapr hands the bytes over as they are.
 */
const subscription = (topic: string, route: string) => ({
  pubsubname: topic,
  topic,
  route,
  metadata: { rawPayload: 'true' },
});

/**
 * The subscriptions Dapr asks for at start: `media-jobs` always, and `transcribe-jobs` only on a
 * worker with transcription on (TC9). A worker with it off never asks for transcribe jobs, and
 * its Dapr has no component for them either (tools/scripts/media-worker.sh).
 */
export function subscriptions(transcribe: boolean) {
  return [
    subscription('media-jobs', ROUTE),
    ...(transcribe ? [subscription('transcribe-jobs', TRANSCRIBE_ROUTE)] : []),
  ];
}

/**
 * The job inside Dapr's delivery: Dapr wraps a raw message in a CloudEvent, with the bytes in
 * `data_base64` (or, for some senders, the JSON itself in `data`). undefined if unreadable.
 */
export function jobFromDelivery(body: unknown): unknown {
  if (!body || typeof body !== 'object') return undefined;
  const event = body as Record<string, unknown>;
  try {
    if (typeof event['data_base64'] === 'string') {
      return JSON.parse(
        Buffer.from(event['data_base64'], 'base64').toString('utf8'),
      );
    }
    const data = event['data'];
    return typeof data === 'string' ? JSON.parse(data) : data;
  } catch {
    return undefined;
  }
}

/** A message's `traceId` (worker.yaml `MediaJob`), unchecked: `traceFromId` checks it. */
function traceIdOf(message: unknown): unknown {
  return message && typeof message === 'object' && !Array.isArray(message)
    ? (message as Record<string, unknown>)['traceId']
    : undefined;
}

/** Whether the request carries Dapr's app API token (header `dapr-api-token`). */
function fromDapr(header: string | string[] | undefined, token: string) {
  if (typeof header !== 'string') return false;
  const given = createHash('sha256').update(header).digest();
  const expected = createHash('sha256').update(token).digest();
  return timingSafeEqual(given, expected);
}

/**
 * `appApiToken`: the secret Dapr's sidecar sends with every call (its APP_API_TOKEN, made afresh
 * by tools/scripts/media-worker.sh for each run). Anything without it is refused, so another
 * program on the machine, or a web page in Joel's browser posting to 127.0.0.1, can't hand the
 * worker a job.
 */
export function workerServer(
  deps: Omit<JobDeps, 'log'>,
  appApiToken: string,
): Server {
  if (appApiToken.length < 32)
    throw new Error('The app API token is too short');
  // Transcription is on exactly when the worker has something to transcribe with (main.ts).
  const transcribe = deps.transcriber !== null;
  const routes = new Set(transcribe ? [ROUTE, TRANSCRIBE_ROUTE] : [ROUTE]);
  return createServer((req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (!fromDapr(req.headers['dapr-api-token'], appApiToken)) {
      req.resume();
      return reply(401, {});
    }
    if (req.method === 'GET' && req.url === '/dapr/subscribe') {
      return reply(200, subscriptions(transcribe));
    }
    if (req.method !== 'POST' || !routes.has(req.url ?? '')) {
      return reply(404, {});
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) tooBig = true;
      else chunks.push(chunk);
    });
    req.on('end', () => {
      let body: unknown;
      if (!tooBig) {
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          body = undefined;
        }
      }
      const message = jobFromDelivery(body);
      // One `event: "job"` per delivery (job-event.ts), written once the reply has gone, in the
      // trace of the request that queued the job when the message names it (LG-11 A).
      const job = jobEvent(deps, traceFromId(traceIdOf(message)));
      job
        .run(() => handleJob(message, job.deps))
        .then(
          (status: Delivery) => {
            reply(200, { status });
            job.write();
          },
          (err: unknown) => {
            // handleJob reports its own errors to the writer's /failed route; reaching here means
            // that report couldn't be made either, so the job stays in the queue, like any other
            // time the writer can't be reached.
            reply(200, { status: 'RETRY' });
            job.crashed(err);
          },
        );
    });
  });
}
