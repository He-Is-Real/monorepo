/**
 * The worker machine's certificate agent (apps/worker-agent; docs/runbooks/worker-os.md,
 * "Enrolment"). Bundled into one file and run by systemd in the worker image:
 *
 *   agent.js prepare   once at each start, before the screen console: name, machine key, screen
 *   agent.js run       always: enrol until admitted, renew, enrol again after expiry
 *   agent.js screen    prints what the screen shows (the `worker-identity` command)
 *
 * Logs are one JSON line each on stdout (libs/logging), which the journal keeps:
 * `journalctl -u worker-identity`.
 */
import { readFile } from 'node:fs/promises';
import { serviceFields, type Severity } from '@heisreal/logging';
import { note } from '@heisreal/logging/event';
import { prepare, runAgent } from './agent';
import { agentPaths, screenPath } from './paths';

serviceFields('worker-agent');

const severityOf = (step: unknown): Severity =>
  step === 'identity_renewal_failed' || step === 'enrolment_failed'
    ? 'WARNING'
    : 'INFO';

const log = (fields: Record<string, unknown>) =>
  note(fields, {
    severity: fields['retry'] ? 'ERROR' : severityOf(fields['step']),
    message: String(fields['step'] ?? 'worker-agent'),
  });

async function main(command: string | undefined): Promise<void> {
  const paths = agentPaths();
  if (command === 'prepare') {
    const { machine } = await prepare(paths);
    log({ step: 'prepared', machine });
    return;
  }
  if (command === 'screen') {
    process.stdout.write(await readFile(screenPath(paths), 'utf8'));
    return;
  }
  if (command === 'run') {
    const stop = new AbortController();
    process.once('SIGTERM', () => stop.abort());
    const override = Number(process.env['WORKER_IDENTITY_RENEW_HOURS']);
    await runAgent({
      paths,
      log,
      signal: stop.signal,
      renewHoursOverride: Number.isFinite(override) ? override : undefined,
    });
    return;
  }
  throw new Error('usage: agent.js prepare | run | screen');
}

main(process.argv[2]).catch((err: unknown) => {
  log({
    step: 'agent_stopped',
    error: err instanceof Error ? err.message : 'error',
  });
  process.exit(1);
});
