/**
 * A file on this machine to its transcript and captions, exactly as a transcribe job makes them
 * from a story's: one JSON line, `{ transcript, captions: { language, vtt } }`. For dev's test
 * clips (dev-seed's transcribe-media); never part of the worker.
 *
 *   node -r @swc-node/register apps/media-worker/src/transcribe-file.ts <recogniser image> <file>
 */
import { resolve } from 'node:path';
import { parseTranscript } from '@heisreal/contracts/transcript';
import { toWebVtt } from './captions';
import { ParakeetRecogniser } from './parakeet';
import { captionLanguage } from './transcribe-job';
import { toParagraphs } from './transcript-rules';

async function main([image, file]: string[]): Promise<void> {
  if (!image || !file) throw new Error('give a recogniser image and a file');
  const { segments, language } = await new ParakeetRecogniser(image).recognise(
    resolve(file),
  );
  const transcript = parseTranscript(toParagraphs(segments, language));
  console.log(
    JSON.stringify({
      transcript,
      captions: {
        language: captionLanguage(language),
        vtt: toWebVtt(segments),
      },
    }),
  );
}

main(process.argv.slice(2)).catch((err) => {
  console.error(`transcribe-file failed: ${(err as Error).message}`);
  process.exit(1);
});
