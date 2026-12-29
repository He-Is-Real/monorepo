'use client';

import { ourSideProblem } from '@/components/errors/problem';
import { useClerk } from '@clerk/react';
import { useRouter } from 'next/navigation';
import { type ReactNode, useId, useRef, useState } from 'react';
import {
  Button,
  Card,
  cn,
  DangerZone,
  FieldLabel,
  Heading,
  Input,
  Notice,
  Text,
} from '@heisreal/web-ui';
import {
  type ApiUser,
  ApiUserProblem,
  ApiUserUnavailable,
  NotSignedIn,
} from '@/lib/api-user';
import {
  personalApiUser,
  SomeoneElseSignedIn,
  usePersonalSession,
} from '@/lib/personal-session';
import { TextLink } from '@/components/page/text-link';
import { signInHref } from '@/lib/return-path';
import { forgetShareStorageOf } from '@/lib/share-storage';
import { signedInAs, useOwnNotice } from './use-own-data';

/** What the person types to delete their account (a typed confirmation). */
const CONFIRM_WORD = 'delete';

/**
 * After `owner`'s account is deleted: their unsaved submit-flow state goes, and they're signed
 * out, but only if they are still the one signed in here. Someone else who signed in on this
 * browser while the deletion was on its way keeps their session and their drafts.
 */
type AfterDeletion = (owner: string) => Promise<void>;

/** "Your data" with Clerk's session: deleting the account ends with Clerk's sign-out. */
export function ClerkYourData() {
  const clerk = useClerk();
  return (
    <YourData
      afterDeletion={async (owner) => {
        forgetShareStorageOf(owner);
        if (signedInAs(owner)) await clerk.signOut({ redirectUrl: '/' });
      }}
    />
  );
}

/** e2e only (E2E_FIXTURES): the same, going home in place of Clerk's sign-out. */
export function FixtureYourData() {
  const router = useRouter();
  return (
    <YourData
      afterDeletion={async (owner) => {
        forgetShareStorageOf(owner);
        if (signedInAs(owner)) router.push('/');
      }}
    />
  );
}

/** The answer says the person's session no longer opens: their account is gone. */
const accountGone = (err: unknown) =>
  (err instanceof NotSignedIn && !(err instanceof SomeoneElseSignedIn)) ||
  (err instanceof ApiUserProblem && err.status === 401);

/** No answer, or the server failed: the deletion may have happened. */
const outcomeUnknown = (err: unknown) =>
  err instanceof ApiUserUnavailable ||
  (err instanceof ApiUserProblem && err.status >= 500);

/**
 * Your data (Joel 2026-10-30): the profile's serious choices about the person's data, in one
 * place. "Download my data" saves everything we hold about them as one JSON file (M2 plan PR 12;
 * Art 15, Art 20); "Delete my account" is how they withdraw their consent and erase everything
 * (plan 4e, 8b P4: deleting the account is the withdrawal) after a typed
 * confirmation, and signs them out. Each story is edited or deleted on its own in My
 * submissions. Filled in by the browser.
 */
export function YourData({ afterDeletion }: { afterDeletion: AfterDeletion }) {
  const session = usePersonalSession();
  const owner = session.status === 'signed-in' ? session.userId : null;
  if (session.status === 'signed-out')
    return (
      <Text size="inherit" tone="quiet">
        <TextLink href={signInHref('/account')} touch>
          Sign in
        </TextLink>{' '}
        to see your profile.
      </Text>
    );
  return (
    // Until we know who is looking, only its space: a signed-out visitor never sees it vanish.
    <section
      aria-labelledby="your-data"
      className={cn('mb-12', session.status === 'unknown' && 'invisible')}
    >
      <Heading level={2} id="your-data" className="mb-5">
        Your data
      </Heading>
      {/* A fresh one for each person: nobody inherits the last person's confirmation or key. */}
      <ul key={owner ?? 'unknown'} className="flex flex-col gap-4">
        <DownloadMyData />
        <DeleteAccount afterDeletion={afterDeletion} />
      </ul>
    </section>
  );
}

/** The part of `GET /v1/account/export` the page reads; the rest goes into the file as it is. */
interface MyDataFile {
  about: { generatedAt: string; linksExpireAt: string | null };
}

/** Hands the browser `text` as a file to save, named `name`. */
function saveFile(name: string, text: string) {
  const url = URL.createObjectURL(
    new Blob([text], { type: 'application/json' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  // After the click has handed it over; revoking at once can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * "Download my data" (Art 15, Art 20; M2 plan PR 12): api-user reads everything of the person's
 * in their own session and sends it as JSON, which is saved as it came, laid out to be read. The
 * token is in a header, so the browser fetches it and saves it itself (a plain link can't carry
 * the token). Media stay at Bunny: the file has links, never files. The file is handed over only
 * while the person who asked is still the one signed in.
 */
function DownloadMyData() {
  const session = usePersonalSession();
  const owner = session.status === 'signed-in' ? session.userId : null;
  const [busy, setBusy] = useState(false);
  const { notice, say } = useOwnNotice<{ alert: boolean; text: ReactNode }>();

  const download = async () => {
    if (!owner || session.status !== 'signed-in') return;
    const api = personalApiUser(session);
    setBusy(true);
    say(owner, undefined);
    try {
      const { data } = await api.get<MyDataFile>('/v1/account/export');
      if (!data?.about?.generatedAt) throw new ApiUserUnavailable('No file');
      if (!signedInAs(owner)) return;
      const name = `he-is-real-my-data-${data.about.generatedAt.slice(0, 10)}.json`;
      saveFile(name, JSON.stringify(data, null, 2));
      say(owner, {
        alert: false,
        text: data.about.linksExpireAt
          ? `Your file ${name} is saved to your downloads. Its links to your videos and pictures work for 7 days.`
          : `Your file ${name} is saved to your downloads.`,
      });
    } catch (err) {
      say(owner, {
        alert: true,
        text: ourSideProblem(err),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card asChild className="p-5 sm:p-6">
      <li data-download-data="">
        <Heading level={3} className="mb-1">
          Download my data
        </Heading>
        <Text size="inherit" tone="quiet" className="mb-4">
          Get a copy of everything we hold about you, in one file (JSON) that
          explains each part: your account and sign-in details, every story
          you’ve started or shared, what you agreed to, favourites and limits.
          Your videos, audio and pictures are in it as links that work for 7
          days, including a link to download each video or audio as an MP4 file.
        </Text>
        <Button
          variant="outline"
          wrap
          disabled={busy || !owner}
          aria-busy={busy}
          onClick={() => void download()}
        >
          {busy ? 'Preparing your file…' : 'Download my data'}
        </Button>
        {notice && (
          <Text
            role={notice.alert ? 'alert' : 'status'}
            size="small"
            tone={notice.alert ? 'danger' : 'inherit'}
            className="mt-3"
          >
            {notice.text}
          </Text>
        )}
      </li>
    </Card>
  );
}

function DeleteAccount({ afterDeletion }: { afterDeletion: AfterDeletion }) {
  const session = usePersonalSession();
  const owner = session.status === 'signed-in' ? session.userId : null;
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const { notice: error, say } = useOwnNotice<ReactNode>();
  // An earlier try whose outcome is unknown (no answer, or a server error) may have deleted the
  // account already: then a refused session means it's gone.
  const uncertain = useRef(false);
  const inputId = useId();
  const ready = typed.trim().toLowerCase() === CONFIRM_WORD;

  /** Whether the account is gone, asked again after an unknown outcome. */
  const recheck = async (api: ApiUser): Promise<boolean> => {
    try {
      await api.get('/v1/account');
      return false;
    } catch (err) {
      return accountGone(err);
    }
  };

  const remove = async () => {
    if (!owner || session.status !== 'signed-in' || !ready) return;
    const api = personalApiUser(session);
    setBusy(true);
    say(owner, undefined);
    let deleted = false;
    try {
      const { status } = await api.command('/v1/account', { method: 'DELETE' });
      // Only our server's own answer to it: any other success can come from a fault in between,
      // with the account still there, so it counts as no usable answer.
      if (status !== 202)
        throw new ApiUserUnavailable('api-user answered without deleting');
      deleted = true;
    } catch (err) {
      if (accountGone(err) && uncertain.current) {
        deleted = true;
      } else if (outcomeUnknown(err)) {
        uncertain.current = true;
        if (await recheck(api)) deleted = true;
        else say(owner, ourSideProblem(err));
      } else {
        say(owner, ourSideProblem(err));
      }
    }
    if (!deleted) {
      setBusy(false);
      return;
    }
    // Only for the person who asked: if someone else signed in meanwhile, this card is
    // already theirs (keyed by owner), and afterDeletion leaves them signed in.
    if (signedInAs(owner)) setDone(true);
    await afterDeletion(owner);
  };

  return (
    <Card asChild className="p-5 sm:p-6">
      <li data-delete-account="">
        <Heading level={3} className="mb-1">
          Delete my account
        </Heading>
        <Text size="inherit" tone="quiet" className="mb-4">
          This withdraws your consent and deletes your stories, your account and
          everything else we hold about you. To take down just one story, use
          Edit or Delete on it in{' '}
          <TextLink href="/my-submissions" touch>
            My submissions
          </TextLink>
          .
        </Text>
        {done ? (
          <Notice kind="success" as="p" role="status" data-deleted="">
            Your account is deleted. Signing you out…
          </Notice>
        ) : (
          // The Danger zone look of every delete that can't be undone. Its step asks for
          // the word typed first, so it brings its own form instead of the plain question.
          <DangerZone
            open={open}
            onOpenChange={setOpen}
            actionLabel="Delete my account"
          >
            <div>
              <Text size="inherit" weight="bold" className="mb-2">
                This deletes, for good:
              </Text>
              <ul className="mb-3 list-disc pl-5">
                <li>your account and your sign-in;</li>
                <li>
                  every story you’ve shared or started, with its video, audio
                  and pictures, wherever it is;
                </li>
                <li>your favourites.</li>
              </ul>
              <p className="mb-3">
                It can’t be undone. It withdraws your consent: we stop keeping
                and publishing your stories, and make no new use of any you let
                us share on social media (copies already shared can’t be
                recalled). We keep a fingerprint of your sign-in’s id, so the
                deleted sign-in can’t make a new account here. It isn’t your
                name or email, but it isn’t anonymous: it can be matched to that
                id.
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void remove();
                }}
              >
                <FieldLabel htmlFor={inputId}>
                  Type <strong>{CONFIRM_WORD}</strong> to confirm
                </FieldLabel>
                <Input
                  id={inputId}
                  size="standard"
                  autoFocus
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  className="mb-4 block max-w-xs"
                />
                <div className="flex flex-wrap gap-3">
                  <Button
                    type="submit"
                    variant="danger"
                    wrap
                    disabled={!ready || busy}
                  >
                    {busy ? 'Deleting…' : 'Delete my account for good'}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    wrap
                    disabled={busy}
                    onClick={() => {
                      setOpen(false);
                      setTyped('');
                    }}
                  >
                    Keep my account
                  </Button>
                </div>
              </form>
            </div>
          </DangerZone>
        )}
        {error && (
          <Text role="alert" size="small" tone="danger" className="mt-3">
            {error}
          </Text>
        )}
      </li>
    </Card>
  );
}
