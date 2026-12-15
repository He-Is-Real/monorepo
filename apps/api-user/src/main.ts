/**
 * api-user: the signed-in person's own reads and commands (Clerk JWT on every route), plus signed webhooks. Signs in as service:api_user; personal queries run as the person.
 * See project docs: context/future/architecture/service-topology.md
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  failedToListen,
  failedToStart,
  START_UP_OPTIONS,
} from '@heisreal/database';
import { API_OPTIONS, corsOptions } from '@heisreal/http';
import { AppModule } from './app/app.module';
import { configure } from './app/configure';
import { startTracing } from '@heisreal/logging/tracing';
import { readSecret } from '@heisreal/secrets/read';

// First: OpenTelemetry spans to Axiom where OpenTofu configured them (off locally).
startTracing({ service: 'api-user', read: (name) => readSecret(name) });

async function bootstrap() {
  // The browser calls this service directly, from web's origin only (CORS_ALLOWED_ORIGINS).
  const app = await NestFactory.create(AppModule, {
    cors: corsOptions(),
    // No Nest body parsers: the app module reads bodies after the rate limits, keeping the raw
    // body for Clerk's and Bunny's webhook signatures (app.module.ts).
    ...API_OPTIONS,
    // A start-up failure exits with code 1 (failedToStart; a refused database sign-in logs one
    // `database_refused` line), and Cloud Run keeps the previous revision.
    ...START_UP_OPTIONS,
  }).catch(failedToStart);
  app.flushLogs();
  // Each request's wide event, then the security headers (configure.ts; the tests share it).
  configure(app);
  app.enableShutdownHooks();
  const port = process.env.PORT ?? 3002;
  await app.listen(port);
  Logger.log(`api-user listening on http://localhost:${port}`);
}

// A port that fails after start-up: one JSON line, then exit 1 (failedToListen).
bootstrap().catch(failedToListen);
