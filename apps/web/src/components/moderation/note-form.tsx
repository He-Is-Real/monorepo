'use client';

import { useEffect, useId, useRef, useState } from 'react';
import {
  Button,
  Field,
  FieldHint,
  FieldLabel,
  Text,
  Textarea,
} from '@heisreal/web-ui';
import { useLimitedField } from '@/lib/limited-field';

/** Longest note a moderator may write (api-admin's limit). */
const NOTE_MAX = 2000;

/** The form a decision opens: Send back, Reject and Hide need a note; Approve and Show don't. */
export type Open = 'request-changes' | 'reject' | 'hide' | null;
export type Noted = Exclude<Open, null>;

const NOTED: Record<
  Noted,
  {
    label: string;
    hint: string;
    confirm: string;
    confirmVariant: 'default' | 'caution' | 'danger';
    field: string;
    /** Why the button is greyed out before anything is typed. */
    empty: string;
  }
> = {
  'request-changes': {
    label: 'Your note to the person',
    hint: 'They see it as “What our team said”, with their story to change. Write kindly: thank them, and say what would help.',
    confirm: 'Send back',
    confirmVariant: 'caution',
    field: 'feedbackToSubmitter',
    empty: 'Write a note first.',
  },
  reject: {
    label: 'Your note to the person',
    hint: 'They see it as “What our team said”. Write kindly: thank them for sharing, and say why it can’t go on the site.',
    confirm: 'Reject',
    confirmVariant: 'danger',
    field: 'feedbackToSubmitter',
    empty: 'Write a note first.',
  },
  hide: {
    label: 'Why it’s being taken down',
    hint: 'The person can read this, as “What our team said”, beside “Taken down by our team” in My submissions.',
    confirm: 'Take down',
    confirmVariant: 'default',
    field: 'reason',
    empty: 'Write a reason first.',
  },
};

/**
 * The note a decision needs (1–2000 characters), and its confirm and Cancel buttons: the review
 * page's, and the Take down form on a published story's own page (the same form).
 * `onSubmit` gets the body to send.
 */
export function NoteForm({
  kind,
  busy,
  onSubmit,
  onCancel,
}: {
  kind: Noted;
  busy: boolean;
  onSubmit: (body: Record<string, string>) => void;
  onCancel: () => void;
}) {
  const noted = NOTED[kind];
  const [note, setNote] = useState('');
  const field = useLimitedField<HTMLTextAreaElement>(note, NOTE_MAX, setNote);
  const noteId = useId();
  const noteRef = useRef<HTMLTextAreaElement>(null);
  // Opening a note moves to it.
  useEffect(() => noteRef.current?.focus(), []);
  const noteLength = [...note.trim()].length;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (noteLength === 0) return;
        onSubmit({ [noted.field]: note.trim() });
      }}
    >
      <Field id={noteId} hint describedBy={`${noteId}-count`}>
        <FieldLabel>{noted.label}</FieldLabel>
        <FieldHint className="mb-2">{noted.hint}</FieldHint>
        <Textarea ref={noteRef} className="min-h-40" required {...field} />
      </Field>
      <Text id={`${noteId}-count`} size="small" tone="quiet" className="mt-1">
        {noteLength.toLocaleString('en-GB')} /{' '}
        {NOTE_MAX.toLocaleString('en-GB')} characters
      </Text>
      <div className="mt-4 flex flex-wrap gap-3">
        <Button
          type="submit"
          wrap
          variant={noted.confirmVariant}
          disabled={busy || noteLength === 0}
          disabledReason={!busy && noteLength === 0 ? noted.empty : undefined}
        >
          {noted.confirm}
        </Button>
        <Button
          type="button"
          variant="outline"
          wrap
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
