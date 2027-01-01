import { wideEvents } from '@heisreal/http';
import { traceFromId } from '@heisreal/logging/event';
import { pushedJob } from './rating/rating-job';

/**
 * One `event: "job"` per call: the media worker's, with the worker's trace (its `traceparent`), and
 * a pushed rating job's, with the trace of the request that asked for it (in the message: Pub/Sub
 * sets no header). Goes after the JSON body parser.
 */
export const jobEvents = (): ReturnType<typeof wideEvents> =>
  wideEvents('workflow', 'job', {
    traceOf: (req) => traceFromId(pushedJob(req.body)?.traceId),
  });
