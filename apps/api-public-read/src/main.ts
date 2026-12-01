/**
 * api-public-read: anonymous public queries only; no auth. Connects to SurrealDB as a read-only (VIEWER) user.
 * See project docs: context/future/architecture/service-topology.md
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { failedToStart, START_UP_OPTIONS } from '@heisreal/database';
import { corsOptions, useSecurityHeaders, wideEvents } from '@heisreal/http';
import { AppModule } from './app/app.module';
import { startTracing } from '@heisreal/logging/tracing';
import { readSecret } from '@heisreal/secrets/read';

// First: OpenTelemetry spans to Axiom where OpenTofu configured them (off locally).
startTracing({ service: 'api-public-read', read: (name) => readSecret(name) });

async function bootstrap() {
  // The browser calls this service directly, from web's origin only (CORS_ALLOWED_ORIGINS).
  const app = await NestFactory.create(AppModule, {
    cors: corsOptions(),
    // A start-up failure exits with code 1 (failedToStart; a refused database sign-in logs one
    // `database_refused` line), and Cloud Run keeps the previous revision.
    ...START_UP_OPTIONS,
  }).catch(failedToStart);
  app.flushLogs();
  // One wide event per request, started before anything else can refuse it (libs/http).
  app.use(wideEvents('api-public-read'));
  // Security headers on every answer, errors and /health included (libs/http).
  useSecurityHeaders(app);
  app.enableShutdownHooks();
  const port = process.env.PORT ?? 3001;
  await app.listen(port);
  Logger.log(`api-public-read listening on http://localhost:${port}`);
}

bootstrap();
