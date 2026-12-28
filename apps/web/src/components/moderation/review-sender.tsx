'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  BLOCK_NOTE_MAX,
  BlockNoteField,
  blockNoteBody,
  blockNoteTooLong,
} from '@/components/admin/admin-block-list';
import { staffProblem } from '@/components/admin/staff-problem';
import { Button, Card, proseClasses, Text } from '@heisreal/web-ui';
import { type ApiUser } from '@/lib/api-user';
import type { ModerationStory } from './moderation-api';

/**
 * Block list (Joel 2026-11-17): the email and the IP address the story
 * was sent with, which api-admin gives Admins only (the address for 30 days, the email as long as
 * the story), each with a Block button that blocks it here, without leaving the page. The Block
 * list page stays for the overview, manual blocking and unblocking.
 */
export function Sender({
  story,
  client,
}: {
  story: ModerationStory;
  client: ApiUser;
}) {
  if (!story.senderEmail && !story.senderIp) return null;
  const startNote = blockNoteStart(story);
  return (
    <Card
      className="mx-auto mb-6 max-w-measure space-y-3 p-4 [overflow-wrap:anywhere]"
      data-sender=""
    >
      {story.senderEmail && (
        <SenderLine
          kind="emails"
          value={story.senderEmail}
          blocked={story.senderEmailBlocked === true}
          startNote={startNote}
          client={client}
        >
          Sent with email{' '}
          <code className={proseClasses.code}>{story.senderEmail}</code>. Only
          admins see this.
        </SenderLine>
      )}
      {story.senderIp && (
        <SenderLine
          kind="ips"
          value={story.senderIp}
          blocked={story.senderIpBlocked === true}
          startNote={startNote}
          client={client}
        >
          Sent from IP address{' '}
          <code className={proseClasses.code}>{story.senderIp}</code>. Only
          admins see this, for 30 days.
        </SenderLine>
      )}
    </Card>
  );
}

/**
 * Joel 2026-11-22: a block note starts with the story's title and the day it was sent,
 * e.g. `Story "Buy cheap…" (sent 20 Nov 2026): `, for the Admin to add why (or clear).
 */
function blockNoteStart(story: ModerationStory): string {
  const sent = story.submittedAt
    ? ` (sent ${new Date(story.submittedAt).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'Europe/London',
      })})`
    : '';
  // Capped so the start alone fits a note: a long title is shortened with "…".
  const room = BLOCK_NOTE_MAX - [...`Story ""${sent}: `].length;
  const chars = [...story.title];
  const title =
    chars.length > room ? `${chars.slice(0, room - 1).join('')}…` : story.title;
  return `Story "${title}"${sent}: `;
}

/**
 * One of the sender's details with its inline Block: Block, then a short confirm with the note
 * box (started with `startNote`), then "Blocked".
 */
function SenderLine({
  kind,
  value,
  blocked: blockedAtLoad,
  startNote,
  client,
  children,
}: {
  kind: 'emails' | 'ips';
  value: string;
  blocked: boolean;
  startNote: string;
  client: ApiUser;
  children: ReactNode;
}) {
  const [step, setStep] = useState<'idle' | 'confirm' | 'busy' | 'done'>(
    blockedAtLoad ? 'done' : 'idle',
  );
  const [error, setError] = useState<ReactNode>(null);
  const [note, setNote] = useState(startNote);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const open = step === 'confirm' || step === 'busy';
  // Opening the confirm moves to the note box, with the cursor after the story's title and date.
  useEffect(() => {
    const box = noteRef.current;
    if (!open || !box) return;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }, [open]);
  const block = async () => {
    if (blockNoteTooLong(note)) return;
    setStep('busy');
    setError(null);
    try {
      await client.command(
        `/v1/admin/block-list/${kind}/${encodeURIComponent(value)}`,
        { method: 'PUT', body: blockNoteBody(note) },
      );
      setStep('done');
    } catch (err) {
      setError(staffProblem(err, 'The sender couldn’t be blocked.'));
      setStep('confirm');
    }
  };
  const attr = kind === 'emails' ? 'data-sender-email' : 'data-sender-ip';
  return (
    <div {...{ [attr]: value }}>
      <p>{children}</p>
      {step === 'done' ? (
        <Text weight="bold" className="mt-1" data-sender-blocked="">
          Blocked
        </Text>
      ) : step === 'idle' ? (
        <Button
          variant="outline"
          wrap
          className="mt-2"
          onClick={() => setStep('confirm')}
        >
          Block
        </Button>
      ) : (
        <div className="mt-2" role="group" aria-label={`Block ${value}`}>
          <p className="mb-2">
            Block <code className={proseClasses.code}>{value}</code>? It stays
            until an Admin removes it.
          </p>
          <div className="mb-3">
            <BlockNoteField
              value={note}
              onChange={setNote}
              textareaRef={noteRef}
            />
          </div>
          {error && (
            <Text role="alert" tone="danger" className="mb-2">
              {error}
            </Text>
          )}
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button
              wrap
              variant="danger"
              disabled={step === 'busy'}
              onClick={() => void block()}
            >
              Block
            </Button>
            <Button
              variant="outline"
              wrap
              disabled={step === 'busy'}
              onClick={() => {
                setError(null);
                setNote(startNote);
                setStep('idle');
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
