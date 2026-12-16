import { execFile } from 'node:child_process';

// Runs a command for the developer tests without blocking Node: a synchronous child process holds
// the event loop, so neither a step's timer nor Playwright's test timeout could fire while it hangs,
// and the test's clean-up would never run. Each command gets its own deadline, after which it is
// killed and the test fails naming the command (never its arguments or output, which may hold a
// token). Killing the command stops only that process: a command that starts something running on
// its own (a Podman container) must also bound that thing itself.

/**
 * Runs `command` with `args` and resolves with its trimmed stdout. Rejects, naming the command and
 * `what` it was for, when it can't start, exits non-zero, or hasn't finished within `timeoutMs` (it
 * is then killed). The rejection carries the exit status only: to see the command's output, rerun
 * it by hand.
 */
export function runCommand(
  command: string,
  args: string[],
  { what, timeoutMs }: { what: string; timeoutMs: number },
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        encoding: 'utf8',
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: 16 * 1024 * 1024,
      },
      (err, stdout) => {
        if (!err) return resolve(stdout.trim());
        const killed = err.killed || err.signal === 'SIGKILL';
        const why = killed
          ? `didn't finish within ${timeoutMs / 1000} s and was stopped`
          : err.code === 'ENOENT'
            ? 'is not installed or not on PATH'
            : `failed (exit ${err.code ?? err.signal}); rerun it by hand to see its output`;
        reject(new Error(`${what}: \`${command}\` ${why}`));
      },
    );
  });
}
