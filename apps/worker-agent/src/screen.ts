/**
 * What the machine's screen console shows at every login (CWA-8q): its name, its key's
 * fingerprint, whether it is enrolled, and a QR code of the one OpenTofu line that admits it
 * (CWA-23). A person matches the name and fingerprint with tools/scripts/worker-pending.sh, or
 * scans the QR code, before adding the line. All of it is public: the key's public part only.
 *
 * The agent writes it to /run/worker-identity/screen.txt; /etc/profile.d/worker-identity.sh
 * shows it when root's console starts, and `worker-identity` shows it again. The Pi's screen
 * holds 50 columns by 15 lines in the console's large font, so the text lines come last and stay
 * within 48 columns, and the QR code needs the smaller font (Ctrl and minus).
 */
import { execFile } from 'node:child_process';
import { createPublicKey, type KeyObject } from 'node:crypto';
import {
  displayFingerprint,
  keySha256,
  openTofuLine,
} from '@heisreal/worker-identity';
import { writeAtomic } from './files';
import { type AgentPaths, screenPath } from './paths';

export type Status =
  | { kind: 'starting' }
  | { kind: 'waiting' }
  | { kind: 'unreachable' }
  | { kind: 'enrolled'; environment: string; until: Date };

/** A QR code of `text` as text (Unicode half blocks), or '' if it cannot be made. */
export type QrCode = (text: string) => Promise<string>;

/** libqrencode's command line tool, from the image (qrencode package). */
export const qrencode: QrCode = (text) =>
  new Promise((resolve) => {
    execFile(
      'qrencode',
      ['-t', 'UTF8', '-m', '2', '-l', 'L', '-o', '-', text],
      { timeout: 10_000 },
      (err, stdout) => resolve(err ? '' : stdout),
    );
  });

const hhmm = (d: Date) => d.toISOString().slice(0, 16).replace('T', ' ');

function statusLines(status: Status): string[] {
  switch (status.kind) {
    case 'starting':
      return ['Starting up.'];
    case 'waiting':
      return [
        'Not added yet. Asks again every 5 minutes.',
        'Add the line in the QR code to OpenTofu',
        'only if name and key match this screen.',
      ];
    case 'unreachable':
      return ['Cannot reach the enrol service.', 'Tries again in 5 minutes.'];
    case 'enrolled':
      return [
        `Enrolled in ${status.environment}.`,
        `Certificate until ${hhmm(status.until)} UTC.`,
      ];
  }
}

export async function screenText(
  machine: string,
  key: KeyObject,
  status: Status,
  qr: QrCode,
): Promise<string> {
  const publicKey = createPublicKey(key);
  const line = openTofuLine(machine, publicKey);
  const code = await qr(line);
  return [
    ...(code ? [code.trimEnd(), ''] : []),
    'OpenTofu line:',
    line,
    '',
    `Worker machine ${machine}`,
    `Key ${displayFingerprint(keySha256(publicKey))}`,
    ...statusLines(status),
    ...(code ? ['Ctrl and minus: smaller text, whole QR code.'] : []),
    '',
  ].join('\n');
}

/** Writes the screen file; the next console login shows it. */
export async function showOnScreen(
  paths: AgentPaths,
  machine: string,
  key: KeyObject,
  status: Status,
  qr: QrCode = qrencode,
): Promise<void> {
  await writeAtomic(
    screenPath(paths),
    await screenText(machine, key, status, qr),
    0o644,
  );
}
