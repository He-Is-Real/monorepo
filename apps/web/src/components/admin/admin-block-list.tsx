'use client';

import { useSearchParams } from 'next/navigation';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AdminAccess } from '@/components/admin/admin-access';
import { emptyAnswer, staffProblem } from '@/components/admin/staff-problem';
import {
  BlockEntries,
  type Entry,
  type Kind,
  SEARCH_MAX,
} from '@/components/admin/block-entries';
import {
  blockNoteBody,
  BlockNoteField,
  blockNoteTooLong,
  trimNote,
} from '@/components/admin/block-note';
import {
  Button,
  Card,
  Field,
  FieldError,
  FieldHint,
  FieldLabel,
  Input,
  Heading,
  Notice,
  Text,
} from '@heisreal/web-ui';
import { termsUpToDate } from '@/components/auth/account-bootstrap';
import { ApiUserProblem, type ApiUser, NotSignedIn } from '@/lib/api-user';
import { restoreBlockListSearch } from '@/lib/block-list-search';

/** The contract's `BlockedEmail` and `BlockedIp`. */
interface BlockedEmail {
  email: string;
  addedBy: string | null;
  addedAt: string;
  note: string | null;
}
interface BlockedIp {
  ip: string;
  addedBy: string | null;
  addedAt: string;
  note: string | null;
}
/** The contract's `BlockList`. */
interface BlockList {
  emails: BlockedEmail[];
  ips: BlockedIp[];
}

/** What an error calls an entry: never the email or address itself (REQ-ERR-032). */
const NAMED: Record<Kind, string> = { emails: 'email', ips: 'IP address' };

const path = (kind: Kind, value: string) =>
  `/v1/admin/block-list/${kind}/${encodeURIComponent(value)}`;

/** Each list's search in the page's address. `ip` is not one: it is an address to block. */
const SEARCH_PARAM = { emails: 'q-emails', ips: 'q-ips' } as const;

/** Puts a list's search in the address, beside what is there; an empty one takes it out. */
function goToSearch(kind: Kind, search: string) {
  const sp = new URLSearchParams(window.location.search);
  if ((sp.get(SEARCH_PARAM[kind]) ?? '') === search) return;
  if (search) sp.set(SEARCH_PARAM[kind], search);
  else sp.delete(SEARCH_PARAM[kind]);
  const query = sp.size ? `?${sp}` : '';
  // The browser holds the whole list, so nothing is asked of the server.
  window.history.pushState(null, '', `${window.location.pathname}${query}`);
}

/** The address to block that the page's address names, from a story's moderation view. */
const ipToBlock = () =>
  new URLSearchParams(window.location.search).get('ip')?.slice(0, 45);

type Loaded =
  | { status: 'loading' }
  | { status: 'failed'; message: ReactNode }
  /** `outdated`: why reading the list again failed, so it is shown as last read. */
  | { status: 'ready'; list: BlockList; outdated?: ReactNode };

/** The service no longer lets this person read the lists: signed out, or not an Admin any more. */
const accessRefused = (err: unknown) =>
  err instanceof NotSignedIn ||
  (err instanceof ApiUserProblem && [401, 403].includes(err.status));

/** What became of the last change, or that one is on its way (`busy`). */
type Note = { kind: 'busy' | 'done' | 'error'; text: ReactNode } | null;
const NOTICE = { busy: 'info', done: 'success', error: 'danger' } as const;

/**
 * The Block list page (Joel 2026-11-11), Admins only (api-admin checks it too): the
 * blocked emails and IP addresses, each with an optional note on why (Joel
 * 2026-11-22), adding one, changing its note and removing one. A blocked email can't create an
 * account or send a story; a blocked IP address can't send a story.
 */
export function AdminBlockList({ apiAdminUrl }: { apiAdminUrl?: string }) {
  return (
    <AdminAccess apiAdminUrl={apiAdminUrl}>
      {(client) => <Blocks client={client} />}
    </AdminAccess>
  );
}

/** What failed, when the list can't be read. */
const LIST_FAILED = 'The block list couldn’t be loaded.';

function Blocks({ client }: { client: ApiUser }) {
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' });
  const [note, setNote] = useState<Note>(null);
  // The email or address a change is on its way for.
  const [busy, setBusy] = useState<string | null>(null);
  const load = useRef(0);
  const noteRef = useRef<HTMLDivElement>(null);

  const refresh = useCallback(() => {
    const mine = ++load.current;
    // Once the lists are on the page they stay, and so does a note being typed in them, unless
    // the person may no longer read them (REQ-ACC-030).
    const failed = (message: ReactNode, refused = false) =>
      setLoaded((was) =>
        was.status === 'ready' && !refused
          ? { ...was, outdated: message }
          : { status: 'failed', message },
      );
    client.get<BlockList>('/v1/admin/block-list').then(
      ({ data, reference }) => {
        if (load.current !== mine) return;
        if (data) setLoaded({ status: 'ready', list: data });
        else failed(staffProblem(emptyAnswer(reference), LIST_FAILED));
      },
      (err: unknown) => {
        if (load.current === mine)
          failed(staffProblem(err, LIST_FAILED), accessRefused(err));
      },
    );
  }, [client]);

  // The searches kept while signing in or agreeing are back before the lists are drawn. When the
  // terms step is next, they wait for that.
  useEffect(() => {
    if (termsUpToDate()) restoreBlockListSearch();
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);
  // Before the browser paints: the lists are locked while a change is on its way, and a pressed
  // button in one would lose the focus to nothing.
  useLayoutEffect(() => {
    if (note) noteRef.current?.focus();
  }, [note]);

  /**
   * Runs one change to `value`, saying `doing` meanwhile, then shows `done` (or `failed` and why) and reads
   * the list again. `done` may depend on the answer's status. Kept between draws, as what uses it
   * is: an entry whose props stay the same isn't drawn again.
   */
  const change = useCallback(
    async (
      value: string,
      doing: string,
      work: () => Promise<{ status: number }>,
      done: string | ((status: number) => string),
      failed: string,
    ): Promise<boolean> => {
      setBusy(value);
      setNote({ kind: 'busy', text: doing });
      try {
        const { status } = await work();
        setNote({
          kind: 'done',
          text: typeof done === 'string' ? done : done(status),
        });
        return true;
      } catch (err) {
        setNote({ kind: 'error', text: staffProblem(err, failed) });
        return false;
      } finally {
        setBusy(null);
        refresh();
      }
    },
    [refresh],
  );

  const add = (kind: Kind, value: string, note: string) =>
    change(
      value,
      `Blocking ${value}…`,
      () =>
        client.command(path(kind, value), {
          method: 'PUT',
          body: blockNoteBody(note),
        }),
      // 201 is new on the list, 200 was already there. Then the entry keeps its
      // first note, so a note typed now is not saved.
      (status) =>
        status === 201
          ? `${value} is blocked.`
          : `${value} was already blocked.${
              trimNote(note) ? ' Its note was not changed.' : ''
            }`,
      `The ${NAMED[kind]} couldn’t be blocked.`,
    );
  /** Any Admin changes the note; blank clears it ("No note yet"). */
  const saveNote = useCallback(
    (kind: Kind, value: string, note: string) =>
      change(
        value,
        `Saving the note on ${value}…`,
        () =>
          client.command(path(kind, value), {
            method: 'PATCH',
            mergePatch: true,
            body: blockNoteBody(note),
          }),
        `The note on ${value} is saved.`,
        'The note couldn’t be saved.',
      ),
    [change, client],
  );
  const remove = useCallback(
    (kind: Kind, value: string) =>
      void change(
        value,
        `Unblocking ${value}…`,
        () => client.command(path(kind, value), { method: 'DELETE' }),
        `${value} is no longer blocked.`,
        `The ${NAMED[kind]} couldn’t be unblocked.`,
      ),
    [change, client],
  );

  if (loaded.status === 'loading') {
    return <Text tone="quiet">Loading the block list…</Text>;
  }
  // What a change did stays beside a list that then can't be read again.
  const outcome = note && (
    <Notice
      // A new one each time, so screen readers hear an alert as one.
      key={note.kind}
      kind={NOTICE[note.kind]}
      ref={noteRef}
      tabIndex={-1}
      role={note.kind === 'error' ? 'alert' : 'status'}
      className="outline-none"
      data-block-status={note.kind}
    >
      {note.text}
    </Notice>
  );
  if (loaded.status === 'failed') {
    return (
      <section className="space-y-8">
        {outcome}
        <Notice kind="danger" as="p" role="alert">
          {loaded.message}
        </Notice>
      </section>
    );
  }

  return (
    <section className="space-y-8">
      {outcome}
      {loaded.outdated && (
        <Notice kind="danger" role="alert" data-block-list-outdated="">
          <p>The lists below may be out of date.</p>
          {loaded.outdated}
        </Notice>
      )}
      <BlockPart
        kind="emails"
        heading="Emails"
        label="Email"
        hint="They can’t create an account or send a story. Someone who already has an account keeps it."
        empty="No emails are blocked."
        entries={loaded.list.emails.map((e) => ({ value: e.email, ...e }))}
        busy={busy}
        onAdd={add}
        onSaveNote={saveNote}
        onRemove={remove}
      />
      <BlockPart
        kind="ips"
        heading="IP addresses"
        label="IP address"
        hint="No story can be sent from this exact address. A story’s moderation view shows the address it was sent from, for 30 days."
        empty="No IP addresses are blocked."
        initial={ipToBlock()}
        entries={loaded.list.ips.map((e) => ({ value: e.ip, ...e }))}
        busy={busy}
        onAdd={add}
        onSaveNote={saveNote}
        onRemove={remove}
      />
    </section>
  );
}

/**
 * One part of the list (emails or IP addresses): its add form, then its search and entries.
 */
function BlockPart({
  kind,
  heading,
  label,
  hint,
  empty,
  initial = '',
  entries,
  busy,
  onAdd,
  onSaveNote,
  onRemove,
}: {
  kind: Kind;
  heading: string;
  label: string;
  hint: string;
  empty: string;
  initial?: string;
  entries: Entry[];
  busy: string | null;
  onAdd: (kind: Kind, value: string, note: string) => Promise<boolean>;
  onSaveNote: (kind: Kind, value: string, note: string) => Promise<boolean>;
  onRemove: (kind: Kind, value: string) => void;
}) {
  const id = useId();
  const [value, setValue] = useState(initial);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Raised by each block, which also clears the search: it could hide what was just blocked.
  const [added, setAdded] = useState(0);
  const asked = useSearchParams().get(SEARCH_PARAM[kind])?.trim() ?? '';
  const search = [...asked].slice(0, SEARCH_MAX).join('');

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const text = value.trim();
    if (!text) {
      setError(
        kind === 'emails' ? 'Enter an email address.' : 'Enter an IP address.',
      );
      return;
    }
    setError(null);
    if (blockNoteTooLong(note)) return;
    void onAdd(kind, text, note).then((ok) => {
      if (ok) {
        setValue('');
        setNote('');
        setAdded((n) => n + 1);
        goToSearch(kind, '');
      }
    });
  }

  return (
    <section aria-labelledby={`${id}-heading`} className="space-y-4">
      <Heading level={2} id={`${id}-heading`}>
        {heading}
      </Heading>
      <Card asChild className="space-y-4 p-4 sm:p-6">
        <form onSubmit={submit} noValidate>
          <Field id={`${id}-value`} hint error={error}>
            <div>
              <FieldLabel>{label}</FieldLabel>
              <Input
                size="standard"
                type={kind === 'emails' ? 'email' : 'text'}
                inputMode={kind === 'emails' ? 'email' : 'text'}
                autoComplete="off"
                spellCheck={false}
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
              <FieldHint className="mt-1">{hint}</FieldHint>
              <FieldError className="mt-1" />
            </div>
          </Field>
          <div>
            <BlockNoteField value={note} onChange={setNote} />
          </div>
          <Button type="submit" wrap disabled={busy !== null}>
            Block
          </Button>
        </form>
      </Card>
      {entries.length === 0 ? (
        <Text tone="quiet">{empty}</Text>
      ) : (
        <BlockEntries
          kind={kind}
          entries={entries}
          search={search}
          busy={busy}
          added={added}
          onSearch={goToSearch}
          onSaveNote={onSaveNote}
          onRemove={onRemove}
        />
      )}
    </section>
  );
}
