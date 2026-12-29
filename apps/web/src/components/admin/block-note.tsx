'use client';

import { useId } from 'react';
import {
  Field,
  FieldError,
  FieldHint,
  FieldLabel,
  Text,
  Textarea,
} from '@heisreal/web-ui';

/** A block note's longest length, in characters (Joel 2026-11-22; api-admin checks it too). */
export const BLOCK_NOTE_MAX = 500;

/** Trims as api-admin and the database do: Unicode White_Space at either end. */
export const trimNote = (note: string) =>
  note.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');

/** A note's length in characters (code points, as api-admin counts), once trimmed. */
const noteLength = (note: string) => [...trimNote(note)].length;

/** Whether a note is over the limit: its form says so and doesn't send it. */
export const blockNoteTooLong = (note: string) =>
  noteLength(note) > BLOCK_NOTE_MAX;

/** The note a Block command sends: trimmed, and none when blank (a note is optional). */
export const blockNoteBody = (note: string) => ({
  note: trimNote(note) || null,
});

/**
 * The note box for a block (Joel 2026-11-22): "Why is it blocked?", with the
 * grey suggestion and, under it, the hint that stays visible. Optional; at most 500 characters.
 * Used on the Block list page (blocking, and Edit note) and in a story's moderation view.
 */
export function BlockNoteField({
  value,
  onChange,
  textareaRef,
}: {
  value: string;
  onChange: (value: string) => void;
  textareaRef?: React.Ref<HTMLTextAreaElement>;
}) {
  const id = useId();
  const length = noteLength(value);
  // No native maxLength: it counts UTF-16 units, so an emoji would count twice.
  const over = length > BLOCK_NOTE_MAX;
  return (
    <Field
      id={`${id}-note`}
      hint
      error={
        over
          ? `Keep the note to ${BLOCK_NOTE_MAX.toLocaleString('en-GB')} characters or fewer.`
          : null
      }
      describedBy={`${id}-count`}
    >
      <FieldLabel>Why is it blocked?</FieldLabel>
      <Textarea
        ref={textareaRef}
        className="min-h-24"
        placeholder="Note the reason, so other Admins know why."
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <FieldHint className="mt-1">
        Only Admins see this note. Write only what explains the block, as if the
        person could read it. Don’t copy their story.
      </FieldHint>
      <Text id={`${id}-count`} size="small" tone="quiet" className="mt-1">
        {length.toLocaleString('en-GB')} /{' '}
        {BLOCK_NOTE_MAX.toLocaleString('en-GB')} characters
      </Text>
      <FieldError className="mt-1" />
    </Field>
  );
}
