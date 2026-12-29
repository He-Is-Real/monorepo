import { buttonVariants, Text } from '@heisreal/web-ui';
import { UploadsLeft, uploadsState } from './allowance';
import { DropZone } from './drop-zone';
import {
  ACCEPT,
  fileLimits,
  formatBytes,
  type UploadFormat,
} from './media-file';
import type { SubmissionLimits } from './share-api';
import type { Kept } from './upload-link';
import { useTitleFirst } from './title-first';

/** What the video or audio panel (upload-panel.tsx) shows: its chooser and where the file stands. */

export type Phase =
  | { at: 'idle' }
  | { at: 'checking'; name: string }
  | { at: 'uploading' | 'paused'; name: string; sent: number; total: number }
  | { at: 'failed'; name: string; sent: number; total: number }
  | { at: 'done'; name: string; total: number };

// The library's button looks, on plain buttons and links; their words wrap at large
// text sizes rather than widening the page.
const primary = buttonVariants({ wrap: true });
const secondary = buttonVariants({ variant: 'outline', wrap: true });

/** Drag and drop or choose a file, with the types, size and length it may be and what's left. */
export function FileChooser({
  format,
  limits,
  noun,
  another,
  off,
  fileInput,
  onFile,
}: {
  format: UploadFormat;
  limits: SubmissionLimits['uploads'];
  noun: string;
  /** A file is uploaded: this one would replace it. */
  another: boolean;
  /** Busy, or a new file waits at a limit. */
  off: boolean;
  fileInput: React.RefObject<HTMLInputElement | null>;
  onFile: (file: File | undefined) => void;
}) {
  const { waits, why } = useTitleFirst();
  const greyed = off || waits;
  // UploadsLeft shows nothing to a person with no weekly limit and no wait.
  const { week, until } = uploadsState(limits);
  const describedBy = [
    why,
    'upload-limits',
    (week || until) && 'upload-allowance',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <DropZone onFile={onFile}>
      <Text tone="quiet">
        {another
          ? `Want to use a different ${noun}? Drag it here, or`
          : `Drag your ${noun} here, or`}
      </Text>
      <label
        className={`${another || waits ? secondary : primary} cursor-pointer has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring ${greyed ? 'pointer-events-none opacity-60' : ''}`}
      >
        {another ? 'Choose another file' : 'Choose a file'}
        <input
          ref={fileInput}
          type="file"
          accept={ACCEPT[format]}
          className="sr-only"
          disabled={greyed}
          aria-describedby={describedBy}
          onChange={(e) => {
            const chosen = e.target.files?.[0];
            // Emptied at once, so choosing the same file again (to try again) is a change.
            e.target.value = '';
            onFile(chosen);
          }}
        />
      </label>
      <Text id="upload-limits" size="small" tone="quiet">
        {fileLimits(limits, format)}
      </Text>
      <Text as="div" size="small" tone="quiet">
        <UploadsLeft limits={limits} noun={noun} id="upload-allowance" />
      </Text>
    </DropZone>
  );
}

/** Where the file stands: unfinished or already on the story, being checked, uploading, or uploaded. */
export function UploadStatus({
  phase,
  kept,
  earlier,
  recording,
  noun,
  pause,
  carryOn,
  cancel,
}: {
  phase: Phase;
  kept: Kept | null;
  /** The story has a file from earlier, and nothing here replaced it. */
  earlier: boolean;
  /**
   * The story's file is a recording made here that hasn't uploaded: only this tab has it, so
   * when it stops before uploading, Try again sends it again (choosing it again isn't possible).
   */
  recording: boolean;
  noun: string;
  pause: () => void;
  carryOn: () => void;
  cancel: () => void;
}) {
  return (
    <>
      {recording && phase.at === 'idle' && (
        <div className="mt-4">
          <Text size="small" tone="normal" role="status">
            Your recording hasn’t finished uploading, and it’s only on this
            device until it has.
          </Text>
          <div className="mt-3 flex flex-wrap gap-3">
            <button type="button" className={primary} onClick={carryOn}>
              Try again
            </button>
            <button type="button" className={secondary} onClick={cancel}>
              Cancel upload
            </button>
          </div>
        </div>
      )}
      {!recording && kept && !kept.done && phase.at === 'idle' && (
        <Text size="small" tone="normal" className="mt-4" role="status">
          Your upload of “{kept.name}” didn’t finish. Choose the same file again
          to carry on from where it stopped.
        </Text>
      )}
      {earlier && phase.at === 'idle' && (
        <Text size="small" tone="quiet" className="mt-4">
          This story already has a {noun}. Choose a file only if you want to
          replace it.
        </Text>
      )}

      {phase.at === 'checking' && (
        <Text size="small" tone="quiet" className="mt-4" role="status">
          Getting “{phase.name}” ready…
        </Text>
      )}

      {(phase.at === 'uploading' ||
        phase.at === 'paused' ||
        phase.at === 'failed') && (
        <UploadProgress
          phase={phase}
          pause={pause}
          carryOn={carryOn}
          cancel={cancel}
        />
      )}

      {phase.at === 'done' && (
        <Text
          weight="bold"
          className="mt-4 [overflow-wrap:anywhere]"
          role="status"
        >
          Uploaded: {phase.name} ({formatBytes(phase.total)})
        </Text>
      )}
    </>
  );
}

/** An upload under way, paused or stopped: how far it got, with Pause, Resume or Try again, and Cancel. */
function UploadProgress({
  phase,
  pause,
  carryOn,
  cancel,
}: {
  phase: Extract<Phase, { at: 'uploading' | 'paused' | 'failed' }>;
  pause: () => void;
  carryOn: () => void;
  cancel: () => void;
}) {
  const percent =
    phase.total > 0 ? Math.floor((phase.sent / phase.total) * 100) : 0;
  return (
    <div className="mt-4">
      <Text size="small" className="mb-2 [overflow-wrap:anywhere]">
        {phase.name}: {formatBytes(phase.sent)} of {formatBytes(phase.total)}
      </Text>
      <div
        role="progressbar"
        aria-label={`Uploading ${phase.name}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={`${percent}%`}
        className="h-3 overflow-hidden rounded-full bg-surface"
      >
        <div
          className="h-full bg-brand transition-[width]"
          style={{ width: `${percent}%` }}
        />
      </div>
      <Text size="small" tone="quiet" className="mt-2" role="status">
        {phase.at === 'uploading'
          ? `${percent}% uploaded. Keep this page open until it’s done.`
          : phase.at === 'paused'
            ? `Paused at ${percent}%.`
            : ''}
      </Text>
      {phase.at === 'failed' && (
        <Text role="alert" tone="danger" className="mt-2">
          The upload stopped. Your story is saved, and you can carry on from
          where it stopped.
        </Text>
      )}
      <div className="mt-3 flex flex-wrap gap-3">
        {phase.at === 'uploading' && (
          <button type="button" className={secondary} onClick={pause}>
            Pause
          </button>
        )}
        {phase.at === 'paused' && (
          <button type="button" className={primary} onClick={carryOn}>
            Resume
          </button>
        )}
        {phase.at === 'failed' && (
          <button type="button" className={primary} onClick={carryOn}>
            Try again
          </button>
        )}
        <button type="button" className={secondary} onClick={cancel}>
          Cancel upload
        </button>
      </div>
    </div>
  );
}
