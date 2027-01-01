'use client';

import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { AdminAccess, useRole } from '@/components/admin/admin-access';
import { NARROW } from '@/components/admin/admin-page';
import { staffProblem } from '@/components/admin/staff-problem';
import { type ApiUser, ApiUserProblem } from '@/lib/api-user';
import type { LegalVersion } from '@/lib/legal';
import {
  Button,
  Heading,
  Notice,
  Quiet,
  StatusBadge,
  Text,
} from '@heisreal/web-ui';
import {
  ask,
  type CurrentConfig,
  paths,
  read,
  type Subject,
} from './admin-api';
import { AiCheckMap } from './ai-check-map';
import {
  changesBetween,
  checkForm,
  type Form,
  type FormErrors,
  formOf,
  toSave,
  wordsOf,
} from './config-model';
import { ConfigFields, useVersions, VersionSection } from './config-sections';
import { usePageDraft } from './draft-state';
import {
  type Happened,
  isWaiting,
  LOAD_FAILED,
  SaveStep,
  StartNotice,
  type Status,
} from './save-step';
import type { TestSet } from './test-results';
import { LastTest, TestStories } from './test-stories';
import { type AiSwitch, useAiSwitch } from './use-ai-switch';
import { useShownTests } from './use-tests';
import { askAgain, askWith, useMapStory } from './use-map-story';
import { draftOf, draftsSettled, type StoredDraft } from './draft-keeper';

/** The title's version and whether it is a draft; null until it is known. */
type Title = { version: number; draft: boolean } | null;

/**
 * /admin/ai-check (AIM-10, REQ-AIC-078, AIM-21, AIM-22): what the AI check is told, drawn as a tube map
 * with one story's scores. An Admin changes it, tries the changes as a draft and saves them as the
 * next version; a Moderator reads the version in use and is never told of a draft. api-admin checks
 * the role on every call.
 */
export function AiCheck({
  apiAdminUrl,
  principles,
}: {
  apiAdminUrl?: string;
  /** Every version of the Sharing Principles, newest first; null when they couldn't be read. */
  principles: LegalVersion[] | null;
}) {
  const [title, setTitle] = useState<Title>(null);
  const role = useRole();
  return (
    <>
      <div className="text-center">
        <Heading level={1} className="mb-3">
          AI check
          {title && (
            <>
              {' '}
              · v{title.version}{' '}
              <StatusBadge
                tone={title.draft ? 'warning' : 'success'}
                className="align-middle"
              >
                {title.draft ? 'Draft' : 'Live'}
              </StatusBadge>
            </>
          )}
        </Heading>
        {role === 'Moderator' && (
          <Text
            size="intro"
            tone="quiet"
            className="mx-auto mb-8 max-w-measure"
          >
            How a story is checked before you see it: the Sharing Principles,
            the prompt and the areas the AI rates.
          </Text>
        )}
      </div>
      <AdminAccess apiAdminUrl={apiAdminUrl} min="Moderator">
        {(client) => (
          <Loader
            client={client}
            isAdmin={role === 'Admin'}
            principles={principles}
            onTitle={setTitle}
          />
        )}
      </AdminAccess>
    </>
  );
}

/** What the page starts from. */
interface Start {
  /** Goes up each time the page starts again. */
  at: number;
  /** Who it was read for. */
  client: ApiUser;
  /** The version in use; null before the first is saved. */
  saved: CurrentConfig | null;
  form: Form;
  /** The draft api-admin gives back, whether or not the page shows it. */
  draft: StoredDraft | null;
  notice: Happened | null;
}

/** The version in use, or null before the first is saved (`404 no_configuration`). */
async function current(client: ApiUser): Promise<CurrentConfig | null> {
  try {
    return await read<CurrentConfig>(client, paths.current);
  } catch (err) {
    if (err instanceof ApiUserProblem && err.code === 'no_configuration')
      return null;
    throw err;
  }
}

function Loader({
  client,
  isAdmin,
  principles,
  onTitle,
}: {
  client: ApiUser;
  isAdmin: boolean;
  principles: LegalVersion[] | null;
  onTitle: (title: Title) => void;
}) {
  const [start, setStart] = useState<Start | null>(null);
  const [problem, setProblem] = useState<ReactNode>(null);
  const aiSwitch = useAiSwitch(client);
  const load = useRef(0);
  /** The draft the page on show knows api-admin has. */
  const known = useRef<StoredDraft | null>(null);
  const onDraft = useCallback((draft: StoredDraft | null) => {
    known.current = draft;
  }, []);
  const empty = principles?.[0]?.version ?? 0;

  /**
   * Reads the version in use. `typed` is kept on top of it, instead of the Admin's stored draft. Next
   * keeps a page that is left, hidden, and Back shows it as it was: it starts again only when the
   * version or the draft is another one now, so what it shows stays where it is.
   */
  const begin = useCallback(
    async (notice: Start['notice'], typed?: Form) => {
      const mine = ++load.current;
      await draftsSettled();
      const saved = await current(client);
      if (load.current !== mine) return;
      const stored = (notice?.kind !== 'saved' && saved?.latestDraft) || null;
      const isKnown = stored?.id === known.current?.id;
      const next: Start = {
        at: mine,
        client,
        saved,
        form:
          typed ??
          (stored ? formOf(stored) : saved ? formOf(saved) : emptyForm(empty)),
        draft: stored && draftOf(saved),
        notice,
      };
      setStart((shown) =>
        shown &&
        !notice &&
        isKnown &&
        shown.client === client &&
        shown.saved?.id === saved?.id
          ? { ...shown, saved }
          : next,
      );
    },
    [client, empty],
  );
  /** Starts again from a version just read, with nothing of the page before it. */
  const show = useCallback(
    (saved: CurrentConfig, draft: StoredDraft | null) => {
      const at = ++load.current;
      setStart({ at, client, saved, form: formOf(saved), draft, notice: null });
    },
    [client],
  );
  /** Says what went wrong in place of the page, which then starts again from what is read next. */
  const fail = useCallback((err: unknown, what: string) => {
    setStart(null);
    setProblem(staffProblem(err, what));
  }, []);
  const first = useCallback(() => {
    setProblem(null);
    begin(null).catch((err: unknown) => fail(err, LOAD_FAILED));
  }, [begin, fail]);
  useEffect(() => {
    first();
    // What just happened is no news to someone who comes back.
    return () => setStart((shown) => shown && { ...shown, notice: null });
  }, [first]);

  if (problem)
    return (
      <Notice kind="danger" role="alert">
        <p>{problem}</p>
        <Button type="button" wrap className="mt-3" onClick={first}>
          Try again
        </Button>
      </Notice>
    );
  if (!start) return <Text tone="quiet">Loading the AI check…</Text>;
  return (
    <Page
      key={start.at}
      client={client}
      isAdmin={isAdmin}
      start={start}
      aiSwitch={aiSwitch}
      principles={principles}
      onTitle={onTitle}
      onNewer={show}
      onDraft={onDraft}
      reload={(typed) => begin({ kind: 'reloaded' }, typed)}
      onSaved={(version) =>
        begin({ kind: 'saved', version }).catch((err: unknown) =>
          fail(err, 'It was saved, but couldn’t be loaded again.'),
        )
      }
    />
  );
}

const emptyForm = (principlesVersion: number): Form => ({
  systemPrompt: '',
  areas: [],
  principlesVersion,
});

/** Another Admin saved a version since this page read one. */
const isStale = (err: unknown) =>
  err instanceof ApiUserProblem &&
  (err.code === 'configuration_changed' || err.code === 'not_current');

/** The first field with a fault gets focus. */
function focusFault(errors: FormErrors) {
  const title = Object.keys(errors.titles)[0];
  const id = errors.prompt
    ? 'ai-check-prompt'
    : title
      ? `area-${title}-title`
      : 'areas';
  const el = document.getElementById(id);
  el?.focus();
  el?.scrollIntoView({ block: 'center' });
}

function Page({
  client,
  isAdmin,
  start,
  aiSwitch,
  principles,
  onTitle,
  onNewer,
  onDraft,
  reload,
  onSaved,
}: {
  client: ApiUser;
  isAdmin: boolean;
  start: Start;
  /** What is sent to the AI now; undefined until it is known. */
  aiSwitch: AiSwitch | undefined;
  principles: LegalVersion[] | null;
  onTitle: (title: Title) => void;
  /** Discarding found a newer version in use, and what is its draft now. */
  onNewer: (saved: CurrentConfig, draft: StoredDraft | null) => void;
  /** Hears which draft api-admin has, as far as the page knows. */
  onDraft: (draft: StoredDraft | null) => void;
  reload: (typed: Form) => Promise<void>;
  /** `version`: the one the save made. */
  onSaved: (version: number) => Promise<void>;
}) {
  const { saved } = start;
  const [form, setForm] = useState(start.form);
  const [errors, setErrors] = useState<FormErrors | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  // A page that is left asks nothing, and blames nothing, when it is shown again.
  useEffect(
    () => () =>
      setStatus((was) =>
        was.kind === 'confirm' || was.kind === 'error' ? { kind: 'idle' } : was,
      ),
    [],
  );
  const { versions, setVersions } = useVersions(client, saved?.id);

  const { before, live, words, changed, nextVersion, version } = standing(
    saved,
    form,
    principles,
  );
  const isDraft = version === nextVersion;
  const changes = changesBetween(before, form);
  const unsaved = changed && status.kind !== 'saved';
  const busy = isWaiting(status);
  const { tests, tested, stories, ofDraft, startTest } = useShownTests(
    client,
    saved,
    start.draft,
    changed ? words : null,
  );
  const map = useMapStory(client, saved, stories, tested, isDraft, words);

  useEffect(() => {
    // A Moderator never hears of a draft: before the first version there is no number to show.
    onTitle(saved || isAdmin ? { version, draft: isDraft } : null);
  }, [onTitle, version, isDraft, saved, isAdmin]);

  const draft = usePageDraft(
    client,
    start.draft,
    saved,
    { form, words, live },
    unsaved,
    status,
    { onNewer, onBehind: () => setStatus({ kind: 'stale' }) },
  );
  useEffect(() => onDraft(draft.known), [onDraft, draft.known]);

  const change = (patch: Partial<Form>) => {
    const next = { ...form, ...patch };
    setForm(next);
    // Faults already shown go as they are put right.
    if (errors) setErrors(checkForm(next));
    if (status.kind === 'error') setStatus({ kind: 'idle' });
  };

  /** Whether the form can be sent; shows its faults when it can't. */
  const valid = (): boolean => {
    const faults = checkForm(form);
    setErrors(faults);
    if (faults) setTimeout(() => focusFault(faults));
    return !faults;
  };

  /** The configuration on the page, as api-admin knows it: the version in use, or a stored draft. */
  const configId = async (): Promise<string> => {
    if (saved && !changed) return saved.id;
    return draft.idOf();
  };

  const wasStale = (err: unknown) => {
    if (!isStale(err)) return false;
    setStatus({ kind: 'stale' });
    return true;
  };

  const check = () => {
    if (changed && !valid()) return;
    void map.check(
      async (subject: Subject) =>
        !changed && subject.kind === 'story'
          ? askAgain(client, subject)
          : askWith(client, await configId(), subject),
      wasStale,
    );
  };

  const test = (set: TestSet) => {
    if (changed && !valid()) return;
    void startTest(set, configId, wasStale);
  };

  const save = async () => {
    setStatus({ kind: 'busy' });
    // A draft on its way would be newer than the version, and come back after it.
    await draftsSettled();
    let made: { version: number };
    try {
      made = await ask(client, paths.configs, {
        version: nextVersion,
        ...toSave(form),
      });
    } catch (err) {
      setStatus(
        isStale(err)
          ? { kind: 'stale' }
          : {
              kind: 'error',
              message: staffProblem(
                err,
                'The configuration couldn’t be saved.',
              ),
            },
      );
      return;
    }
    setStatus({ kind: 'saved' });
    await onSaved(made.version);
  };

  const askConfirm = (event: FormEvent) => {
    event.preventDefault();
    if (valid()) setStatus({ kind: 'confirm' });
  };

  if (!saved && !isAdmin)
    return (
      <Quiet>
        No AI check configuration has been saved yet. An Admin saves the first
        one.
      </Quiet>
    );
  return (
    <>
      {start.notice && (
        <StartNotice happened={start.notice} inUse={saved?.version ?? 0} />
      )}
      <AiCheckMap
        client={client}
        map={map}
        tests={stories}
        testsProblem={tests.unread}
        onReadTests={tests.again}
        form={form}
        version={version}
        draft={isDraft}
        canTest={isAdmin}
        aiSwitch={aiSwitch}
        onCheck={check}
      />
      <div className={`mx-auto mt-10 space-y-8 ${NARROW}`}>
        {!isAdmin && (
          <Quiet>
            Only an Admin can change this configuration. You see the version in
            use.
          </Quiet>
        )}
        <TestStories
          client={client}
          tests={tests}
          tested={tested}
          next={version}
          draft={isDraft}
          versions={versions}
          aiSwitch={aiSwitch}
          isReady={[map.read, versions, aiSwitch].every(Boolean)}
          onTest={isAdmin ? test : null}
        />
        <VersionSection
          client={client}
          saved={saved}
          versions={versions}
          onVersions={setVersions}
        />
        {isAdmin ? (
          <form onSubmit={askConfirm} noValidate className="space-y-8">
            <fieldset
              disabled={busy || status.kind === 'confirm'}
              aria-busy={busy}
              className="min-w-0"
            >
              <ConfigFields
                form={form}
                saved={saved}
                errors={errors}
                busy={busy}
                principles={principles}
                onChange={change}
              />
            </fieldset>
            <SaveStep
              status={status}
              setStatus={setStatus}
              changes={unsaved ? changes : []}
              version={nextVersion}
              onSave={() => void save()}
              onUndo={() => {
                setForm(before);
                setErrors(null);
                draft.discard();
                // A stale page still needs the newer version first.
                if (status.kind !== 'stale') setStatus({ kind: 'idle' });
              }}
              onReload={() => reload(form)}
              note={
                <>
                  {draft.line}
                  <LastTest results={ofDraft} />
                </>
              }
            />
            {!unsaved && draft.line}
          </form>
        ) : (
          <ConfigFields
            form={form}
            saved={saved}
            errors={null}
            busy={false}
            principles={principles}
          />
        )}
      </div>
    </>
  );
}

/** Where the form stands against the version in use. */
function standing(
  saved: CurrentConfig | null,
  form: Form,
  principles: LegalVersion[] | null,
) {
  const before = saved
    ? formOf(saved)
    : emptyForm(principles?.[0]?.version ?? 0);
  const words = wordsOf(form);
  const changed = words !== wordsOf(before);
  const nextVersion = (saved?.version ?? 0) + 1;
  return {
    before,
    /** The words in use; null before the first version is saved. */
    live: saved && wordsOf(before),
    words,
    changed,
    nextVersion,
    /** The title's: a page with changes, or nothing saved yet, is the next version's draft. */
    version: changed || !saved ? nextVersion : saved.version,
  };
}
