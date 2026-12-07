/**
 * What the machine's screen console shows (CWA-8q): its name, its key's fingerprint, whether it
 * is enrolled, the one OpenTofu line that admits it (CWA-23), and on request a QR code of that
 * line. A person matches the name and fingerprint with tools/scripts/worker-pending.sh before
 * adding the line. All of it is public: the key's public part only.
 *
 * The agent writes two files. /run/worker-identity/screen.txt is shown when root's console starts
 * (/etc/profile.d/worker-identity.sh) and by `worker-identity`; its lines stay within 48 columns,
 * as the Pi's 800 by 480 screen holds 50 columns by 15 lines in the large text (CWA-37). The QR
 * code (53 columns by 27 lines for a P-256 key) cannot fit that, so it is in its own file,
 * /run/worker-identity/qr.txt, shown alone by `worker-identity qr` once Ctrl and minus has made
 * the text small (100 columns by 30 lines on the Pi; /etc/kmscon/kmscon.conf).
 */
import { execFile } from 'node:child_process';
import { createPublicKey, type KeyObject } from 'node:crypto';
import {
  displayFingerprint,
  keySha256,
  openTofuLine,
} from '@heisreal/worker-identity';
import { writeAtomic } from './files';
import { type AgentPaths, qrPath, screenPath } from './paths';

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
        'Add its line to OpenTofu only if name and key',
        'match this screen.',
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

/** How to see the QR code, within the large text's 48 columns. */
const QR_HELP = [
  'QR code: Ctrl and minus, then worker-identity qr',
  'Ctrl and plus: large text again.',
];

export function screenText(
  machine: string,
  key: KeyObject,
  status: Status,
  hasQr: boolean,
): string {
  const publicKey = createPublicKey(key);
  return [
    'OpenTofu line:',
    openTofuLine(machine, publicKey),
    '',
    `Worker machine ${machine}`,
    `Key ${displayFingerprint(keySha256(publicKey))}`,
    ...statusLines(status),
    ...(hasQr ? QR_HELP : []),
    '',
  ].join('\n');
}

/** The QR code alone, with the name and key under it to match while scanning. */
export function qrText(machine: string, key: KeyObject, code: string): string {
  const publicKey = createPublicKey(key);
  return [
    code.trimEnd(),
    `${machine}  Key ${displayFingerprint(keySha256(publicKey))}`,
    '',
  ].join('\n');
}

/** Writes the screen and QR files; the next console login shows them. */
export async function showOnScreen(
  paths: AgentPaths,
  machine: string,
  key: KeyObject,
  status: Status,
  qr: QrCode = qrencode,
): Promise<void> {
  const code = await qr(openTofuLine(machine, createPublicKey(key)));
  if (code) await writeAtomic(qrPath(paths), qrText(machine, key, code), 0o644);
  await writeAtomic(
    screenPath(paths),
    screenText(machine, key, status, code !== ''),
    0o644,
  );
}
