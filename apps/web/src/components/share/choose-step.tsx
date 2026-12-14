import { type ReactNode, useState } from 'react';
import { ChoiceCards, Heading, Quiet, Text } from '@heisreal/web-ui';
import type { MyStory, StoryFormat } from './share-api';
import { SubmissionsLeft, UploadsLeft, uploadsState } from './allowance';
import { type HeadingRef, NOUN, useLimits } from './share-steps';
import { Actions, primary, secondary, StepHeading } from './step-layout';
import { fileLimits } from './upload-panel';

/** A draft from "Your drafts" that didn't open, and the message under it (REQ-SHR-168). */
export interface NotOpened {
  id: string;
  problem: ReactNode;
}

/** The first step: how to share (written, video or audio), or carry on with a draft. */
export function ChooseStep({
  heading,
  drafts,
  notOpened,
  onStart,
  onContinue,
}: {
  heading: HeadingRef;
  drafts: MyStory[];
  /** A draft whose Continue failed, and the message shown under it (REQ-SHR-168). */
  notOpened: NotOpened | null;
  onStart: (format: StoryFormat) => Promise<void>;
  onContinue: (id: string) => Promise<void>;
}) {
  const limits = useLimits();
  /** A start or a Continue under way (the open draft saving first): one at a time. */
  const [busy, setBusy] = useState(false);
  const once = async (act: () => Promise<void>) => {
    setBusy(true);
    try {
      await act();
    } finally {
      setBusy(false);
    }
  };
  const [format, setFormat] = useState<StoryFormat>('written');
  // Starting a story waits at a limit, said plainly: a new draft past the open
  // drafts allowed, or a video or audio story while no upload can start.
  const draftsFull =
    limits.openDrafts.max !== null &&
    limits.openDrafts.open >= limits.openDrafts.max;
  const uploadsHeld =
    format !== 'written' && !!uploadsState(limits.uploads).until;
  const held = draftsFull || uploadsHeld;
  const options = [
    { value: 'written', label: 'Written', note: 'Write it here' },
    { value: 'video', label: 'Video', note: 'Upload a video file' },
    { value: 'audio', label: 'Audio', note: 'Upload an audio file' },
  ] as const;
  const start: Record<StoryFormat, string> = {
    written: 'Write my story',
    video: 'Share my video',
    audio: 'Share my audio',
  };
  return (
    <div>
      <StepHeading heading={heading}>How would you like to share?</StepHeading>
      <ChoiceCards
        legend="Choose how to share"
        name="format"
        options={options}
        value={format}
        onValueChange={setFormat}
      />
      <Text size="small" tone="quiet" className="mt-4">
        Recorded a video or a voice note already? Upload the file. Recording
        straight from this page comes later.
      </Text>
      <Quiet
        as="section"
        aria-label="What you can share this week"
        className="mt-4 flex flex-col gap-2"
      >
        <SubmissionsLeft limits={limits} />
        {format !== 'written' && (
          <>
            <UploadsLeft
              limits={limits.uploads}
              noun={NOUN[format]}
              id="start-uploads"
            />
            <p data-file-limits="">
              {format === 'video' ? 'Videos' : 'Audio files'}:{' '}
              {fileLimits(limits.uploads, format)}
            </p>
          </>
        )}
        {draftsFull && (
          <Text id="start-drafts" tone="normal">
            You have{' '}
            {limits.openDrafts.open === 1
              ? 'a draft'
              : `${limits.openDrafts.open} drafts`}{' '}
            on the go, which is as many as you can keep at once. Carry on with
            {limits.openDrafts.open === 1 ? ' it' : ' one of them'} below, or
            delete one from your account page to start a new one.
          </Text>
        )}
      </Quiet>
      {drafts.length > 0 && (
        <section aria-labelledby="your-drafts" className="mt-8">
          <Heading level={3} size="sub" id="your-drafts" className="mb-3">
            Your drafts
          </Heading>
          <ul className="flex flex-col gap-2">
            {drafts.map((d) => (
              <li
                key={d.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-3"
              >
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {d.title}
                  {d.primaryFormat !== 'written' && (
                    <Text as="span" size="inherit" tone="quiet">
                      {' '}
                      ({d.primaryFormat})
                    </Text>
                  )}
                </span>
                <button
                  type="button"
                  className={secondary}
                  disabled={busy}
                  aria-label={`Continue “${d.title}”`}
                  onClick={() => void once(() => onContinue(d.id))}
                >
                  Continue
                </button>
                {notOpened?.id === d.id && (
                  <Text role="alert" tone="danger" className="basis-full">
                    {notOpened.problem}
                  </Text>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {notOpened && !drafts.some((d) => d.id === notOpened.id) && (
        <Text role="alert" tone="danger" className="mt-8">
          {notOpened.problem}
        </Text>
      )}
      <Actions>
        <a href="/get-ready" className={secondary}>
          Tips for getting ready
        </a>
        <button
          type="button"
          className={primary}
          disabled={held || busy}
          aria-describedby={
            draftsFull
              ? 'start-drafts'
              : uploadsHeld
                ? 'start-uploads'
                : undefined
          }
          onClick={() => void once(() => onStart(format))}
        >
          {start[format]}
        </button>
      </Actions>
    </div>
  );
}
