/**
 * The media worker (M2 plan item 13; media-worker-final.html): runs on Joel's
 * machine beside Dapr's sidecar, which pulls `media-jobs` for it. For each check job it asks
 * Bunny (read-only key) about the video and calls the result writer on Cloud Run with what it
 * found. For each render job it makes an audio story's picture video (render.ts) with a one-hour
 * upload pass from the writer (audio-picture-video.html) and, asked for just before each
 * download, a 2-minute link to one copy of the story's sound. It holds no Bunny key but the
 * library's read-only one. It never touches the database,
 * keeps a job's files only in memory ($XDG_RUNTIME_DIR) while the job runs and listens on
 * 127.0.0.1 only.
 *
 * Start it with tools/scripts/media-worker.sh (docs/runbooks/media.md, "Media ready"), which starts
 * Dapr beside it. It signs in as the media-worker Google account with this machine's own
 * certificate (identity/): nobody's gcloud login, no Google key file. The certificate is
 * renewed here every few hours.
 */
import { SecretManagerServiceClient } from '@google-cloud/secret-manager';
import { flushLogSinks, type Severity, serviceFields } from '@heisreal/logging';
import { startAxiomLogs } from '@heisreal/logging/axiom';
import { flushTracing, startTracing } from '@heisreal/logging/tracing';
import { LOG_SINKS, note } from '@heisreal/logging/event';
import { JsonLogger } from '@heisreal/logging/nest';
import { SecretsService } from '@heisreal/secrets';
import { Logger } from '@nestjs/common';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { BunnyStreamReader, checkAnswer } from './bunny';
import { cloudLoggingSink } from './cloud-logging';
import { workerIdentity } from './identity';
import { readyRecogniser } from './parakeet';
import { FfmpegRenderer } from './render';
import { workerServer } from './server';
import { RenderSlot } from './render-job';
import { SendBacks, sendBacksFile } from './send-backs';
import { type Stage, StartError, stopReason } from './stop-reason';
import { SoundTranscriber } from './transcribe';
import { workerSettings } from './settings';
import { httpWriter } from './writer';

/** How long the read-only key is used before it is read again (a rotated key arrives). */
const KEY_MAX_AGE_MS = 5 * 60_000;
/** The email in a Google ID token (Google just gave it to us, so it isn't verified again). */
function tokenEmail(token: string): unknown {
  const payload = token.split('.')[1] ?? '';
  return (
    JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      email?: unknown;
    }
  ).email;
}

// Off Cloud Run there is no K_SERVICE: name this process before anything logs.
serviceFields('media-worker');

// libs/secrets' own Nest `Logger` lines in the same format.
Logger.overrideLogger(new JsonLogger());

/**
 * How serious a line is (Joel, 2026-11-14: severities in the worker's logs too): the worker
 * stopping or a failed certificate renewal is an error; the rest is routine. A job's severity
 * comes from its outcome (job-event.ts).
 */
function severityOf(entry: Record<string, unknown>): Severity {
  return entry['step'] === 'stopped' ||
    entry['step'] === 'identity_renewal_failed'
    ? 'ERROR'
    : 'INFO';
}

/**
 * One line outside any job (start-up, certificate renewal, stopping) in the shared JSON format
 * (libs/logging): on stdout, and in Cloud Logging once the worker has signed in. Each job's facts
 * go on its own `event: "job"` instead (job-event.ts).
 */
const log = (fields: Record<string, unknown>) =>
  note(fields, {
    severity: severityOf(fields),
    message: String(fields['step'] ?? 'media-worker'),
  });

/**
 * Where the count of each job's send-backs is kept across a restart (send-backs.ts SendBacks): beside
 * the machine's identity, under $XDG_STATE_HOME (~/.local/state). Job ids and numbers only.
 */
function sendBacksPath(): string {
  const state =
    process.env['XDG_STATE_HOME'] || join(homedir(), '.local', 'state');
  return join(state, 'heisreal', 'media-worker', 'send-backs.json');
}

/** What the worker is doing, for its `stopped` line. */
let stage: Stage = 'settings';

async function main() {
  const {
    project,
    account,
    writerUrl,
    library,
    keySecret,
    workDir,
    defaultPicture,
    port,
    appApiToken,
    recogniserScript,
  } = workerSettings();
  const audience = writerUrl.origin;

  stage = 'sign_in';
  // The machine's certificate: the script points Application Default Credentials at
  // it, so every Google call below is made as media-worker; ID tokens come from identity/.
  const identity = await workerIdentity(log);
  const idToken = () => identity.idToken(audience);
  // From here on every line also goes to Cloud Logging, as media-worker (Log Writer).
  const cloudLogs = cloudLoggingSink(project, identity.google);
  LOG_SINKS.push(cloudLogs);
  // Refuse to run as anyone else: the worker may do only what media-worker may.
  const email = tokenEmail(await idToken());
  if (email !== account) {
    throw new StartError(
      'Signed in as another account than MEDIA_WORKER_ACCOUNT',
    );
  }

  stage = 'secrets';
  // Named here, or Google's library asks Cloud Resource Manager for the project's name at start-up:
  // media-worker may not read that, and the refusal stops the worker (image/start.image-spec.ts).
  const secrets = new SecretsService(
    new SecretManagerServiceClient({ projectId: project }),
    project,
  );
  // Every line also goes to Axiom when media-worker.sh names the dataset and the token's
  // secret (`axiom-ingest-token`, read as media-worker); without them, one warning.
  await startAxiomLogs({ read: (name) => secrets.get(name) });
  // Each job's span goes to the traces dataset too, with the same token.
  startTracing({ service: 'media-worker', read: (name) => secrets.get(name) });
  const bunny = new BunnyStreamReader(library, () =>
    secrets.get(keySecret, 'latest', { maxAgeMs: KEY_MAX_AGE_MS }),
  );
  const renderer = new FfmpegRenderer({
    bunny,
    workDir,
    defaultPicture,
  });
  stage = 'recogniser';
  // Transcription (TC9): only with a recogniser that can run here (parakeet.ts readyRecogniser).
  const transcriber = recogniserScript
    ? new SoundTranscriber({
        bunny,
        recogniser: await readyRecogniser(recogniserScript),
        workDir,
      })
    : null;
  stage = 'running';
  const server = workerServer(
    {
      check: (video) => checkAnswer(bunny, video),
      renderer,
      renderSlot: new RenderSlot(),
      // With transcription off (null) the worker asks Dapr for media-jobs only (server.ts, TC9).
      transcriber,
      transcribeSlot: new RenderSlot(),
      sendBacks: new SendBacks(Date.now, sendBacksFile(sendBacksPath())),
      writer: httpWriter(writerUrl.toString(), idToken),
    },
    appApiToken,
  );
  server.listen(port, '127.0.0.1', () =>
    log({
      step: 'started',
      account,
      port,
      code: transcriber ? 'transcription_on' : 'transcription_off',
    }),
  );
  const stop = () => {
    identity.stop();
    server.close(() => {
      // The last lines and spans reach Cloud Logging and Axiom before the worker exits (at most
      // 3 seconds).
      void Promise.all([
        cloudLogs.flush(),
        flushLogSinks(3000),
        flushTracing(3000),
      ]).then(() => process.exit(0));
    });
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

/**
 * One line says why the worker stopped, once, and never quotes the error (stop-reason.ts). Google's
 * clients also reject promises nobody can await (their `initialize()`); those end here too.
 */
let stopping = false;
function stopped(err: unknown) {
  if (stopping) return;
  stopping = true;
  log({ step: 'stopped', ...stopReason(err, stage) });
  void flushLogSinks(3000).then(() => process.exit(1));
}
process.on('unhandledRejection', stopped);
process.on('uncaughtException', stopped);
main().catch(stopped);
