/**
 * worker-enrol: where a new worker machine asks for its first certificate (CWA-4; its own small
 * service, WES-1). Open to the internet with one route, `POST /v1/enrolments` (WES-2,
 * libs/contracts/openapi/worker-enrol.yaml): a machine listed in OpenTofu with its own key gets a
 * 24-hour certificate signed by the authority's Cloud KMS key, recorded as that machine's newest.
 * Renewal stays on cert-signer, which only the media-worker account may call. No database.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { writeLog } from '@heisreal/logging';
import { JsonLogger } from '@heisreal/logging/nest';
import { startTracing } from '@heisreal/logging/tracing';
import { readSecret } from '@heisreal/secrets/read';
import { AppModule } from './app/app.module';
import { APP_OPTIONS, configure } from './app/configure';

// First: OpenTelemetry spans to Axiom where OpenTofu configured them (off locally).
startTracing({ service: 'worker-enrol', read: (name) => readSecret(name) });

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // The body parsers come after the rate limiter (configure.ts).
    ...APP_OPTIONS,
    abortOnError: false,
    bufferLogs: true,
    // The shared JSON log format (libs/logging).
    logger: new JsonLogger(),
  });
  app.flushLogs();
  configure(app);
  app.enableShutdownHooks();
  const port = process.env.PORT ?? 3006;
  await app.listen(port);
  Logger.log(`worker-enrol listening on http://localhost:${port}`);
}

bootstrap().catch((err: unknown) => {
  // A bad setting (config.ts) stops it here; Cloud Run keeps the previous revision.
  writeLog('ERROR', 'failed_to_start', {
    step: 'failed_to_start',
    error: err instanceof Error ? err.message : 'error',
  });
  process.exit(1);
});
