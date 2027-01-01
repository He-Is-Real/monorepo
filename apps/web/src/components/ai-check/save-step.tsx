'use client';

import { type ReactNode, useEffect, useRef } from 'react';
import { SaveBar } from '@/components/admin/limits-save-bar';
import { staffProblem } from '@/components/admin/staff-problem';
import { Button, Confirm, Notice } from '@heisreal/web-ui';

export const LOAD_FAILED = 'The AI check’s configuration couldn’t be loaded.';

/** Where saving stands. */
export type Status =
  /** `saved`: stored, and the version it made is being read. */
  | { kind: 'idle' | 'confirm' | 'busy' | 'saved' }
  | { kind: 'error'; message: ReactNode }
  /**
   * Another version was saved meanwhile. `failed`: reloading didn't work either. `reloading`: the newer
   * version is on its way, and nothing can be typed that its arrival would lose.
   */
  | { kind: 'stale'; failed?: ReactNode; reloading?: boolean };

/** Whether the form waits for an answer: the save's, or the newer version's after one or a 409. */
export const isWaiting = (status: Status): boolean =>
  status.kind === 'busy' ||
  status.kind === 'saved' ||
  (status.kind === 'stale' && !!status.reloading);

/** What just happened: a save, and the version it made, or a reload. */
export type Happened =
  { kind: 'saved'; version: number } | { kind: 'reloaded' };

/** What just happened, focused as the page starts again. */
export function StartNotice({
  happened,
  inUse,
}: {
  happened: Happened;
  /** The version in use: another Admin may have saved one since. */
  inUse: number;
}) {
  const { kind } = happened;
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => notice.current?.focus(), []);
  return (
    <Notice
      kind={kind === 'saved' ? 'success' : 'info'}
      ref={notice}
      tabIndex={-1}
      role="status"
      className="mb-6 outline-none"
      data-save-status={kind === 'saved' ? 'done' : 'reloaded'}
    >
      {happened.kind === 'saved'
        ? `Saved as version ${happened.version}.${happened.version === inUse ? ' Every check uses it from now on.' : ''}`
        : `Version ${inUse} is in use now, and what you typed is still here on top of it. Look through the changes at the bottom before you save.`}
    </Notice>
  );
}

/** The end of an Admin's form: why it didn't save, the "Are you sure?" step, or the save bar. */
export function SaveStep({
  status,
  setStatus,
  changes,
  version,
  onSave,
  onUndo,
  onReload,
  note,
}: {
  status: Status;
  setStatus: (status: Status) => void;
  /** None while nothing differs from the version in use. */
  changes: { field: string; text: string }[];
  /** The version a save makes. */
  version: number;
  onSave: () => void;
  onUndo: () => void;
  onReload: () => Promise<void>;
  /** How the draft did on the test stories. */
  note: ReactNode;
}) {
  const alert = useRef<HTMLDivElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    alert.current?.focus();
  }, [status]);
  if (status.kind === 'confirm')
    return (
      <Confirm
        question={`Save as version ${version}?`}
        confirmLabel="Yes, save"
        onConfirm={onSave}
        onCancel={() => setStatus({ kind: 'idle' })}
        returnFocus={saveButton}
      >
        <p>Every check uses it from then on. Earlier ratings stay.</p>
        <ul>
          {changes.map(({ field, text }) => (
            <li key={field}>{text}</li>
          ))}
        </ul>
      </Confirm>
    );
  const reloading = status.kind === 'stale' && !!status.reloading;
  const reload = () => {
    setStatus({ kind: 'stale', reloading: true });
    onReload().catch((err: unknown) =>
      setStatus({ kind: 'stale', failed: staffProblem(err, LOAD_FAILED) }),
    );
  };
  return (
    <>
      {(status.kind === 'error' || status.kind === 'stale') && (
        <Notice
          kind="danger"
          ref={alert}
          tabIndex={-1}
          role="alert"
          className="outline-none"
          data-save-status={status.kind}
        >
          {status.kind === 'error' ? (
            status.message
          ) : (
            <>
              <p>
                Another Admin saved a version while you were here. Reload to see
                it. What you typed stays on the page.
              </p>
              {status.failed && <p className="mt-2">{status.failed}</p>}
              <Button
                type="button"
                wrap
                className="mt-3"
                disabled={reloading}
                onClick={reload}
              >
                Reload
              </Button>
            </>
          )}
        </Notice>
      )}
      {changes.length > 0 && (
        <SaveBar
          changes={changes}
          busy={isWaiting(status)}
          stale={status.kind === 'stale'}
          onUndo={onUndo}
          saveRef={saveButton}
          saveLabel={`Save as version ${version}…`}
          note={note}
        />
      )}
    </>
  );
}
