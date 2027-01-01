/**
 * workflow: the media result writer (M2 plan item 13; media-worker-final.html). A Cloud Run
 * service the media worker calls directly with its answers; it writes them to the storyFile
 * rows and ends their mediaJob rows, signed in as service:workflow. It also rates stories with the
 * AI check, for jobs Pub/Sub pushes to it (rating/). Never on GKE; only the media worker's and that
 * subscription's Google accounts may call it (Cloud Run IAM).
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  failedToListen,
  failedToStart,
  START_UP_OPTIONS,
} from '@heisreal/database';
import { AppModule } from './app/app.module';
import { jobEvents } from './app/job-events';
import { startTracing } from '@heisreal/logging/tracing';
import { readSecret } from '@heisreal/secrets/read';

// First: OpenTelemetry spans to Axiom where OpenTofu configured them (off locally).
startTracing({ service: 'workflow', read: (name) => readSecret(name) });

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // A start-up failure exits with code 1 (failedToStart; a refused database sign-in logs one
    // `database_refused` line), and Cloud Run keeps the previous revision.
    ...START_UP_OPTIONS,
  }).catch(failedToStart);
  app.flushLogs();
  // A transcribe answer carries a transcript of up to 200,000 characters and its captions
  // (libs/contracts transcript.ts MAX_CAPTIONS_CHARS): over Express's 100 kB default.
  app.useBodyParser('json', { limit: '6mb' });
  // Right after the parser (a rating job's trace is in its message), before anything else can refuse.
  app.use(jobEvents());
  app.enableShutdownHooks();
  const port = process.env.PORT ?? 3004;
  await app.listen(port);
  Logger.log(`workflow listening on http://localhost:${port}`);
}

// A port that fails after start-up: one JSON line, then exit 1 (failedToListen).
bootstrap().catch(failedToListen);
