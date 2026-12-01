import {
  countFailedLogWrite,
  failedLogWrites,
  type LogSink,
  type Severity,
  writeEntry,
} from '../index';

/**
 * Where an event goes: stdout (Cloud Run hands it to Cloud Logging, London), which also hands it
 * to every sink added with `addLogSink` (Axiom; `@heisreal/logging/axiom`). Tests replace
 * the list to capture events.
 */
export type { LogSink };

const stdoutSink: LogSink = { write: writeEntry };

/** Every sink an event is written to. */
export const LOG_SINKS: LogSink[] = [stdoutSink];

export { failedLogWrites };

export function emit(severity: Severity, entry: Record<string, unknown>): void {
  for (const sink of LOG_SINKS) {
    try {
      sink.write(severity, entry);
    } catch {
      countFailedLogWrite();
    }
  }
}
