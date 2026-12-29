'use client';

import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { AdminAccess } from '@/components/admin/admin-access';
import { emptyAnswer, staffProblem } from '@/components/admin/staff-problem';
import {
  Button,
  Card,
  Confirm,
  Field,
  FieldError,
  FieldHint,
  FieldLabel,
  Input,
  Heading,
  Notice,
  Select,
  Text,
} from '@heisreal/web-ui';
import { type ApiUser, StaleVersion } from '@/lib/api-user';
import {
  ALL,
  checkLimits,
  type Field as Limit,
  fieldsOf,
  GROUP_OF,
  GROUPS,
  LABEL,
  number,
  range,
  type Settings,
  shown,
  type Values,
} from './limits-model';
import { SaveBar } from './limits-save-bar';

type Loaded =
  | { status: 'loading' }
  | { status: 'failed'; message: ReactNode }
  | { status: 'ready'; settings: Settings };

/**
 * The submission limits for staff, Admin and above (api-admin checks it
 * too). Every limit is a plain question with its unit, pre-filled with the value in force;
 * Save lists what changes and asks to confirm, then saves the whole set at the version read. If
 * another admin saved meanwhile, api-admin refuses (412) and the page asks to reload.
 */
export function AdminLimits({ apiAdminUrl }: { apiAdminUrl?: string }) {
  return (
    <AdminAccess apiAdminUrl={apiAdminUrl}>
      {(client) => <Limits client={client} />}
    </AdminAccess>
  );
}

/** What failed, when the limits can't be shown. */
const LOAD_FAILED = 'The limits couldn’t be loaded.';

function Limits({ client }: { client: ApiUser }) {
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' });
  const [saved, setSaved] = useState(false);
  const load = useRef(0);

  const refresh = useCallback(() => {
    const mine = ++load.current;
    setLoaded({ status: 'loading' });
    client.get<Settings>('/v1/admin/submission-settings').then(
      ({ data, reference }) => {
        if (load.current !== mine) return;
        setLoaded(
          data
            ? { status: 'ready', settings: data }
            : {
                status: 'failed',
                message: staffProblem(emptyAnswer(reference), LOAD_FAILED),
              },
        );
      },
      (err: unknown) => {
        if (load.current === mine)
          setLoaded({
            status: 'failed',
            message: staffProblem(err, LOAD_FAILED),
          });
      },
    );
  }, [client]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  if (loaded.status === 'loading') {
    return <Text tone="quiet">Loading the limits…</Text>;
  }
  if (loaded.status === 'failed') {
    return (
      <Notice kind="danger" as="p" role="alert">
        {loaded.message}
      </Notice>
    );
  }
  return (
    <LimitsForm
      key={loaded.settings.version}
      settings={loaded.settings}
      saved={saved}
      reload={() => {
        setSaved(false);
        refresh();
      }}
      save={async (values) => {
        await client.command('/v1/admin/submission-settings', {
          method: 'PUT',
          body: values,
          version: loaded.settings.version,
        });
        setSaved(true);
        refresh();
      }}
    />
  );
}

type Status =
  | { kind: 'idle' }
  | { kind: 'confirm'; values: Values; changes: Limit[] }
  | { kind: 'busy' }
  /** `field`: the first limit to fix, focused instead of the message. */
  | { kind: 'error'; message: ReactNode; field?: Limit }
  /** Another admin saved meanwhile (412): reload, then change them again. */
  | { kind: 'stale' };

/**
 * Joel, 2026-11-17: one group at a time, picked from a side list (768 px and up) or a
 * "Group" drop-down (phones). Every limit stays in the one form, so values typed in a group
 * survive switching. A changed box is outlined in teal, and a save bar says what changed (in
 * every group) with Undo and Save as soon as anything differs from the saved values.
 */
function LimitsForm({
  settings,
  saved,
  reload,
  save,
}: {
  settings: Settings;
  saved: boolean;
  reload: () => void;
  save: (values: Values) => Promise<void>;
}) {
  const id = useId();
  const start = Object.fromEntries(
    ALL.map(({ field }) => [field, shown(field, settings.settings[field])]),
  ) as Record<Limit, string>;
  const [text, setText] = useState(start);
  const [errors, setErrors] = useState<Partial<Record<Limit, string>>>({});
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [group, setGroup] = useState(0);
  const alert = useRef<HTMLDivElement>(null);
  const done = useRef<HTMLParagraphElement>(null);
  /** The save bar's Save button: focus goes back to it after "Cancel". */
  const saveButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (status.kind === 'error' && status.field)
      document.getElementById(`${id}-${status.field}`)?.focus();
    else if (status.kind === 'error' || status.kind === 'stale')
      alert.current?.focus();
  }, [status, id]);
  useEffect(() => {
    if (saved) done.current?.focus();
  }, [saved]);

  /** The limits whose box differs from the saved value, in page order. */
  const edited = ALL.filter(({ field }) => text[field].trim() !== start[field]);
  const groupHasError = (i: number) =>
    fieldsOf(GROUPS[i]).some(({ field }) => errors[field]);

  function askConfirm(event: React.FormEvent) {
    event.preventDefault();
    const result = checkLimits(settings, text, start);
    if ('errors' in result) {
      setErrors(result.errors);
      // Never silent in a hidden group: show the first group with an error and focus the field.
      const first = ALL.find(({ field }) => result.errors[field])?.field;
      if (first !== undefined) setGroup(GROUP_OF[first]);
      setStatus({
        kind: 'error',
        message: 'Some limits need fixing: see the fields marked below.',
        field: first,
      });
      return;
    }
    setErrors({});
    const changes = ALL.map((f) => f.field).filter(
      (f) => result.values[f] !== settings.settings[f],
    );
    if (changes.length === 0) {
      setStatus({ kind: 'error', message: 'Nothing has changed.' });
      return;
    }
    setStatus({ kind: 'confirm', values: result.values, changes });
  }

  async function doSave(values: Values) {
    setStatus({ kind: 'busy' });
    try {
      await save(values);
    } catch (err) {
      setStatus(
        err instanceof StaleVersion
          ? { kind: 'stale' }
          : {
              kind: 'error',
              message: staffProblem(err, 'The limits couldn’t be saved.'),
            },
      );
    }
  }

  function undo() {
    setText(start);
    setErrors({});
    // A stale save still needs a reload first.
    if (status.kind !== 'stale') setStatus({ kind: 'idle' });
  }

  const describe = (field: Limit, value: number) =>
    `${number(Number(shown(field, value)))} ${LABEL[field].unit}`;
  /** A box's value as the save bar shows it: grouped digits when it's a number, else as typed. */
  const typed = (t: string) => {
    const n = Number(t.trim());
    return t.trim() !== '' && Number.isFinite(n) ? number(n) : `“${t}”`;
  };
  const current = GROUPS[group];
  const rows = (fields: typeof ALL) => (
    <div className="mt-2 divide-y divide-border">
      {fields.map(({ field, label, unit, note }) => {
        const { min, max } = range(settings, field);
        const error = errors[field];
        const changed = text[field].trim() !== start[field];
        return (
          <Field key={field} id={`${id}-${field}`} hint error={error}>
            <div className="min-w-0 py-4" data-limit={field}>
              <div className="flex flex-col gap-2 @lg:grid @lg:grid-cols-[minmax(0,1fr)_8rem_minmax(0,11rem)] @lg:items-center @lg:gap-x-3">
                <div className="min-w-0">
                  <FieldLabel className="mb-0">{label}</FieldLabel>
                  <FieldHint>
                    Allowed {number(min)}–{number(max)}
                    {note && <span className="mt-1 block">{note}</span>}
                  </FieldHint>
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 @lg:contents">
                  <Input
                    size="standard"
                    name={field}
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    value={text[field]}
                    data-changed={changed ? '' : undefined}
                    onChange={(e) => {
                      setText({ ...text, [field]: e.target.value });
                      if (status.kind !== 'busy' && status.kind !== 'stale')
                        setStatus({ kind: 'idle' });
                    }}
                    className={`w-32 max-w-full min-w-0 text-right tabular-nums @lg:w-full ${
                      changed
                        ? 'outline-2 outline-offset-0 outline-primary outline-solid'
                        : ''
                    }`}
                  />
                  <Text as="span" tone="normal" className="min-w-0">
                    {unit}
                  </Text>
                </div>
              </div>
              <FieldError className="mt-1 @lg:text-right" />
            </div>
          </Field>
        );
      })}
    </div>
  );

  return (
    <section className="space-y-6">
      {saved && (
        <Notice
          kind="success"
          as="p"
          ref={done}
          tabIndex={-1}
          role="status"
          className="outline-none"
          data-save-status="done"
        >
          Saved. The new limits apply now.
        </Notice>
      )}
      <form onSubmit={askConfirm} className="space-y-6" noValidate>
        <div className="md:grid md:grid-cols-[12rem_minmax(0,1fr)] md:items-start md:gap-8">
          {/* 768 px and up: the groups down the side. */}
          <div
            role="group"
            aria-label="Limit groups"
            className="hidden md:block"
          >
            <ul className="space-y-1">
              {GROUPS.map((g, i) => (
                <li key={g.title}>
                  <Text
                    asChild
                    tone={i === group ? 'normal' : 'quiet'}
                    weight={i === group ? 'bold' : 'normal'}
                  >
                    <button
                      type="button"
                      aria-current={i === group ? 'true' : undefined}
                      onClick={() => setGroup(i)}
                      data-group-tab={g.title}
                      className={`flex min-h-11 w-full flex-col justify-center rounded-r-lg border-l-[3px] px-3 py-2 text-left ${
                        i === group
                          ? 'border-primary bg-accent'
                          : 'border-transparent hover:bg-accent'
                      }`}
                    >
                      {g.title}
                      {groupHasError(i) && (
                        <Text as="span" size="small" tone="danger">
                          Needs fixing
                        </Text>
                      )}
                    </button>
                  </Text>
                </li>
              ))}
            </ul>
          </div>
          {/* Phones: a drop-down. */}
          <div className="mb-4 md:hidden">
            <FieldLabel htmlFor={`${id}-group`}>Group</FieldLabel>
            <Select
              id={`${id}-group`}
              value={String(group)}
              options={GROUPS.map((g, i) => ({
                value: String(i),
                label: `${g.title}${groupHasError(i) ? ' (needs fixing)' : ''}`,
              }))}
              onValueChange={(v) => setGroup(Number(v))}
              wrapperClassName="w-full"
            />
          </div>

          <Card className="@container min-w-0 p-4 sm:p-6">
            <fieldset key={current.title} className="min-w-0">
              <Heading as="legend" size="sub">
                {current.title}
              </Heading>
              {'note' in current && (
                <Text size="small" tone="quiet" className="mt-1">
                  {current.note}
                </Text>
              )}
              {'sections' in current
                ? current.sections.map((section, i) => (
                    <fieldset
                      key={section.title}
                      aria-describedby={`${id}-section-${i}`}
                      className="mt-6 min-w-0"
                    >
                      <legend>
                        <Heading size="eyebrow">{section.title}</Heading>
                      </legend>
                      <Text
                        id={`${id}-section-${i}`}
                        size="small"
                        tone="quiet"
                        className="mt-1"
                      >
                        {section.note}
                      </Text>
                      {rows(section.fields)}
                    </fieldset>
                  ))
                : rows(current.fields)}
            </fieldset>
          </Card>
        </div>

        {status.kind === 'error' && (
          <Notice
            kind="danger"
            ref={alert}
            tabIndex={-1}
            role="alert"
            className="outline-none"
            data-save-status="error"
          >
            {status.message}
          </Notice>
        )}
        {status.kind === 'stale' && (
          <Notice
            kind="danger"
            ref={alert}
            tabIndex={-1}
            role="alert"
            className="outline-none"
            data-save-status="stale"
          >
            <p>
              Someone else changed the limits while you were editing, so yours
              weren’t saved. Reload to see theirs, then make your changes again.
            </p>
            <Button type="button" wrap className="mt-3" onClick={reload}>
              Reload
            </Button>
          </Notice>
        )}

        {status.kind === 'confirm' && (
          <Confirm
            data-confirm=""
            question="Save these changes?"
            confirmLabel="Yes, save"
            onConfirm={() => doSave(status.values)}
            onCancel={() => setStatus({ kind: 'idle' })}
            returnFocus={saveButton}
          >
            <p>
              They apply to everyone from their next step, including stories
              already started.
            </p>
            <ul className="[overflow-wrap:anywhere]">
              {status.changes.map((f) => (
                <li key={f}>
                  {LABEL[f].label}: {describe(f, settings.settings[f])} →{' '}
                  {describe(f, status.values[f])}
                </li>
              ))}
            </ul>
          </Confirm>
        )}

        {edited.length > 0 && status.kind !== 'confirm' && (
          <SaveBar
            changes={edited.map(({ field, label, unit }) => ({
              field,
              text: `${label}: ${typed(start[field])} → ${typed(text[field])} ${unit}`,
            }))}
            busy={status.kind === 'busy'}
            stale={status.kind === 'stale'}
            onUndo={undo}
            saveRef={saveButton}
          />
        )}
      </form>
    </section>
  );
}
