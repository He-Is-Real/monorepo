import { startTracing } from '@heisreal/logging/tracing';
import { readSecret } from '@heisreal/secrets/read';
import { RequestEnds, watchSentStatus } from './request-end';

/**
 * Starts OpenTelemetry for the website's server (instrumentation.ts `register`, first):
 * Next's built-in spans and the proxy's event span go to Axiom's traces dataset where OpenTofu set
 * `AXIOM_TRACES_DATASET`, `AXIOM_DOMAIN` and `AXIOM_TOKEN_SECRET` (the token read from Secret
 * Manager in `GCP_PROJECT` at start-up, in the background, and again once a minute while it can't be
 * read). Never stops the server. Spans are also recorded where they aren't sent, for
 * {@link RequestEnds} only, and every response's status sent is watched
 * ({@link watchSentStatus}): each request's event gets the page's route, result, status sent and
 * time when its response ends (request-end.ts).
 */
export function startWebTracing(): void {
  watchSentStatus();
  startTracing({
    service: 'web',
    read: (name) => readSecret(name),
    processors: [new RequestEnds()],
  });
}
