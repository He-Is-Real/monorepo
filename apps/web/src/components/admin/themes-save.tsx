'use client';

import { type ReactNode, useEffect, useRef } from 'react';
import { Button, Notice, Text } from '@heisreal/web-ui';
import { type Change } from './themes-model';
import { Modal } from './theme-dialogs';

/** 412's words: never merged; the admin reloads and makes their changes again. */
const STALE = 'Someone else changed themes. Reload to see their changes';

/** Why Save didn't go through, focused when it appears; a stale save offers Reload. */
export function SaveProblem({
  status,
  reload,
}: {
  status: { kind: 'error'; message: ReactNode } | { kind: 'stale' };
  reload: () => void;
}) {
  const alert = useRef<HTMLDivElement>(null);
  useEffect(() => {
    alert.current?.focus();
  }, [status]);
  return (
    <Notice
      kind="danger"
      ref={alert}
      tabIndex={-1}
      role="alert"
      className="mt-6 outline-none"
      data-save-status={status.kind}
    >
      <p>{status.kind === 'stale' ? STALE : status.message}</p>
      {status.kind === 'stale' && (
        <Button type="button" wrap className="mt-3" onClick={reload}>
          Reload
        </Button>
      )}
    </Notice>
  );
}

const unsaved = (n: number) => `${n} unsaved change${n === 1 ? '' : 's'}`;

/** One Save button, always in view at the bottom, with how many changes are waiting. */
export function SaveBar({
  changes,
  busy,
  stale,
  onDiscard,
  onSave,
}: {
  changes: Change[];
  busy: boolean;
  stale: boolean;
  onDiscard: () => void;
  onSave: () => void;
}) {
  const n = changes.length;
  return (
    <div
      role="region"
      aria-label="Save changes"
      className="sticky bottom-0 z-20 mt-8 border-t border-border bg-background/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur sm:rounded-t-2xl sm:border-x"
    >
      <div className="flex flex-wrap items-center gap-3">
        <Text size="small" className="min-w-0 flex-1" data-unsaved={n}>
          <strong>{n === 0 ? 'No unsaved changes' : unsaved(n)}</strong>
          {n > 0 && (
            <Text
              as="span"
              size="inherit"
              tone="quiet"
              className="line-clamp-1 max-sm:hidden"
            >
              {changes.map((c) => c.text).join(' · ')}
            </Text>
          )}
        </Text>
        {n > 0 && (
          <Button
            type="button"
            variant="outline"

            disabled={busy}
            onClick={onDiscard}
          >
            Discard
          </Button>
        )}
        <Button
          type="button"

          disabled={n === 0 || busy || stale}
          onClick={onSave}
        >
          {busy ? 'Saving…' : 'Save changes'}
        </Button>
      </div>
    </div>
  );
}

/** Save's summary: the changes with a side effect first, then the rest. */
export function ConfirmSave({
  changes,
  onSave,
  onClose,
}: {
  changes: Change[];
  onSave: () => void;
  onClose: () => void;
}) {
  const effects = changes.filter((c) => c.sideEffect);
  const rest = changes.filter((c) => !c.sideEffect);
  const n = changes.length;
  const first = useRef<HTMLButtonElement>(null);
  return (
    <Modal
      title={`Save ${n} change${n === 1 ? '' : 's'}?`}
      onClose={onClose}
      initialFocus={first}
    >
      {effects.length > 0 && (
        <div>
          <p className="mb-2">
            {effects.length === 1
              ? 'One of them affects more than this page:'
              : `${effects.length} of them affect more than this page:`}
          </p>
          <ul className="list-disc space-y-1 pl-5" data-side-effects="">
            {effects.map((c) => (
              <li key={c.text}>{c.text}</li>
            ))}
          </ul>
        </div>
      )}
      {rest.length > 0 && (
        <div>
          {effects.length > 0 && <p className="mb-2">Also:</p>}
          <ul className="list-disc space-y-1 pl-5">
            {rest.map((c) => (
              <li key={c.text}>{c.text}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap gap-3">
        <Button ref={first} type="button" wrap onClick={onSave}>
          Save changes
        </Button>
        <Button type="button" variant="outline" wrap onClick={onClose}>
          Go back
        </Button>
      </div>
    </Modal>
  );
}
