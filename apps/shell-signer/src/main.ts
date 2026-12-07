/**
 * shell-signer: 10-minute OpenSSH certificates for a shell on a worker machine (CWA-5 B; route
 * WES-3). A developer's throwaway public key in, a certificate signed by this environment's
 * shell-ca Cloud KMS key out. No database, nothing stored. Only the accounts OpenTofu lists may
 * call it (Cloud Run IAM, and the route checks the list again).
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { writeLog } from '@heisreal/logging';
import { JsonLogger } from '@heisreal/logging/nest';
import { wideEvents } from '@heisreal/http/wide-events';
import { AppModule } from './app/app.module';
import { startTracing } from '@heisreal/logging/tracing';
import { readSecret } from '@heisreal/secrets/read';

// First: OpenTelemetry spans to Axiom where OpenTofu configured them (off locally).
startTracing({ service: 'shell-signer', read: (name) => readSecret(name) });

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    abortOnError: false,
    bufferLogs: true,
    logger: new JsonLogger(),
  });
  app.flushLogs();
  // One wide event per request, started before anything else can refuse it (libs/http).
  app.use(wideEvents('shell-signer'));
  app.enableShutdownHooks();
  const port = process.env.PORT ?? 3006;
  await app.listen(port);
  Logger.log(`shell-signer listening on http://localhost:${port}`);
}

bootstrap().catch((err: unknown) => {
  // A bad setting (config.ts) stops it here; Cloud Run keeps the previous revision.
  writeLog('ERROR', 'failed_to_start', {
    step: 'failed_to_start',
    error: err instanceof Error ? err.message : 'error',
  });
  process.exit(1);
});
