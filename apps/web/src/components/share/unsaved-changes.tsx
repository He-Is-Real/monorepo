'use client';

import { useId, useState } from 'react';
import { Button, Card, Heading, ScrollBox, Text } from '@heisreal/web-ui';
import type { KeptChanges, KeptField } from './draft-kept';

const LABEL: Record<KeptField, string> = {
  title: 'Title',
  body: 'Your story',
};

/**
 * Each kept field's box is named apart from the editor's own fields ("Title", "Your story"), so
 * a screen reader moving by landmark or label never takes it for the field it edits.
 */
const BOX: Record<KeptField, string> = {
  title: 'Your unsaved title',
  body: 'Your unsaved story',
};

/**
 * "Your unsaved changes" (REQ-SAV-006, DH8): the words this tab had not saved when the person
 * reloaded their story after it changed elsewhere. Their own text, not an error (REQ-ERR-032),
 * so a plain panel: each field with Copy, and one Discard. Nothing here is ever sent.
 */
export function UnsavedChanges({
  kept: { changes, discard },
  className,
}: {
  kept: KeptChanges;
  className?: string;
}) {
  const heading = useId();
  const [copied, setCopied] = useState<number | null>(null);
  if (changes.length === 0) return null;
  const copy = (i: number) => {
    navigator.clipboard?.writeText(changes[i].text).then(
      () => setCopied(i),
      () => undefined, // no clipboard: the words can still be selected
    );
  };
  return (
    <Card asChild className={className}>
      <section
        aria-labelledby={heading}
        data-unsaved-changes=""
        className="p-[16px] sm:p-6"
      >
        <Heading id={heading} level={2} size="sub">
          Your unsaved changes
        </Heading>
        <Text size="small" tone="quiet" className="mt-1">
          Your story was changed somewhere else, so these words from this tab
          weren’t saved. They stay here until you discard them. Copy anything
          you want back into your story.
        </Text>
        <ul className="mt-4 space-y-4">
          {changes.map((k, i) => (
            <li key={`${k.field}:${i}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Text weight="bold">{LABEL[k.field]}</Text>
                <Button type="button" variant="outline" onClick={() => copy(i)}>
                  {copied === i ? 'Copied' : 'Copy'}
                  <span className="sr-only"> {LABEL[k.field]}</span>
                </Button>
              </div>
              <ScrollBox
                label={BOX[k.field]}
                className="mt-2 max-h-48"
              >
                <Text className="whitespace-pre-wrap">{k.text}</Text>
              </ScrollBox>
            </li>
          ))}
        </ul>
        <Button
          type="button"
          variant="outline"
          wrap
          className="mt-4"
          onClick={discard}
        >
          Discard
        </Button>
      </section>
    </Card>
  );
}
