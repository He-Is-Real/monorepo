/**
 * Writes src/app/speech.json: each generated clip's transcript and captions, made by the media
 * worker's own recogniser and transcript rules from the clip's file (REQ-TRN-001 to 008,
 * REQ-TRN-013), so their times are real. It fails when a clip's words aren't the ones its spec
 * says: change its sentence or voice in src/app/media.ts until the recogniser hears them all.
 *
 *   pnpm nx run dev-seed:generate-media
 *   pnpm nx run dev-seed:transcribe-media     (needs Podman; pulls the worker image, about 1.8 GB)
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLIPS, type Speech } from '../app/media';
import { clipFile } from './ffmpeg';
import { MEDIA_DIR } from './generate';
import { runCommand } from './run-command';

const ROOT = join(__dirname, '../../../..');
const RECORD = join(__dirname, '../app/speech.json');
const IMAGE =
  process.env['MEDIA_WORKER_IMAGE'] ?? 'ghcr.io/he-is-real/media-worker:dev';

const words = (text: string) =>
  (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).join(' ');

async function main(): Promise<void> {
  await runCommand('podman', ['pull', '--quiet', IMAGE], {
    what: 'pulling the worker image',
    timeoutMs: 20 * 60_000,
  });
  const speech: Record<string, Speech> = {};
  for (const [id, clip] of Object.entries(CLIPS)) {
    // The worker's code through its command: an app never imports another app.
    const heard = JSON.parse(
      await runCommand(
        'node',
        [
          '-r',
          '@swc-node/register',
          join(ROOT, 'apps/media-worker/src/transcribe-file.ts'),
          IMAGE,
          join(MEDIA_DIR, clipFile(id, clip)),
        ],
        { what: `transcribing ${id}`, timeoutMs: 5 * 60_000 },
      ),
    ) as Speech;
    const text = heard.transcript.map((p) => p.text).join(' ');
    if (words(text) !== words(clip.says.join(' ')))
      throw new Error(`${id}: the recogniser heard "${text}"`);
    speech[id] = heard;
    console.log(`${id}: ${JSON.stringify(heard.transcript)}`);
  }
  writeFileSync(RECORD, `${JSON.stringify(speech, null, 2)}\n`);
  console.log(`Wrote ${RECORD}. Commit it with the clips' new Bunny record.`);
}

main().catch((err) => {
  console.error(`transcribe-media failed: ${(err as Error).message}`);
  process.exit(1);
});
