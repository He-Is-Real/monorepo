import { Text } from '@heisreal/web-ui';
import type { StoryFormat } from './share-api';
import { type HeadingRef, NOUN } from './share-steps';
import { Actions, primary, secondary, StepHeading } from './step-layout';

/** Prompts to think about before writing or recording: guidance only, never stored. */
const PROMPTS = [
  {
    title: 'What was your life like before?',
    text: 'Set the scene. What were you going through?',
  },
  {
    title: 'What happened?',
    text: 'The moment, the encounter, the turning point.',
  },
  { title: 'What changed?', text: 'How is your life different now?' },
];

export function PrepareStep({
  heading,
  format,
  onNext,
  onBack,
}: {
  heading: HeadingRef;
  format: StoryFormat;
  onNext: () => void;
  onBack: () => void;
}) {
  return (
    <div>
      <StepHeading heading={heading}>Prepare your story</StepHeading>
      <Text tone="quiet" className="mb-5">
        Some questions to think about before you{' '}
        {format === 'written' ? 'write' : 'record'}. They’re only here to help:
        nothing on this step is saved.
      </Text>
      <ul className="flex flex-col gap-3">
        {PROMPTS.map((p) => (
          <li
            key={p.title}
            className="rounded-xl border-l-[3px] border-brand bg-surface px-4 py-3"
          >
            <Text weight="bold">{p.title}</Text>
            <Text size="small" tone="quiet">
              {p.text}
            </Text>
          </li>
        ))}
      </ul>
      <Actions>
        <button type="button" className={secondary} onClick={onBack}>
          Back
        </button>
        <button type="button" className={primary} onClick={onNext}>
          {format === 'written' ? 'Start writing' : `Upload my ${NOUN[format]}`}
        </button>
      </Actions>
    </div>
  );
}
