'use client';

import { type ReactNode, useEffect, useState } from 'react';
import { staffProblem } from '@/components/admin/staff-problem';
import { VersionText } from '@/components/legal/version-text';
import type { ApiUser } from '@/lib/api-user';
import type { LegalVersion } from '@/lib/legal';
import { shortDate } from '@/lib/legal-text';
import {
  Button,
  Card,
  Disclosure,
  Field,
  FieldError,
  FieldHint,
  FieldLabel,
  Heading,
  Select,
  Text,
  Textarea,
} from '@heisreal/web-ui';
import {
  type ConfigVersions,
  type CurrentConfig,
  paths,
  isVersions,
  read,
  savedAt,
} from './admin-api';
import { AreaCards } from './area-cards';
import type { Form, FormErrors } from './config-model';

/** One part of the page, named by its heading; the map links to its `id`. */
function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="space-y-4">
      <Heading id={`${id}-heading`}>{title}</Heading>
      {children}
    </section>
  );
}

/** The version in use, and every one before it. */
export function VersionSection({
  client,
  saved,
  versions,
  onVersions,
}: {
  client: ApiUser;
  saved: CurrentConfig | null;
  /** As far as they have been read; null while loading, or the words that say why they weren't. */
  versions: ConfigVersions | ReactNode;
  onVersions: (versions: ConfigVersions) => void;
}) {
  const [problem, setProblem] = useState<ReactNode>(null);
  const [busy, setBusy] = useState(false);
  const list = isVersions(versions) ? versions : null;
  const more = async () => {
    if (!list?.nextCursor) return;
    setBusy(true);
    setProblem(null);
    try {
      const next = await read<ConfigVersions>(
        client,
        paths.versions(list.nextCursor),
      );
      onVersions({ ...next, data: [...list.data, ...next.data] });
    } catch (err) {
      setProblem(staffProblem(err, 'More versions couldn’t be loaded.'));
    }
    setBusy(false);
  };
  return (
    <Section id="version" title="The configuration">
      {!saved ? (
        <Text tone="quiet">
          Nothing has been saved yet, so the AI check has nothing to run.
        </Text>
      ) : (
        <div>
          <Text tone="quiet" className="[overflow-wrap:anywhere]">
            Current: <VersionName version={saved.version} lower />, saved{' '}
            <time dateTime={saved.at}>{savedAt(saved.at)}</time>
            {saved.savedByEmail && ` by ${saved.savedByEmail}`}, written against
            Sharing Principles version {saved.principlesVersion}. Every rating
            since then used it.
          </Text>
          <Disclosure summary="See all versions" className="mt-1">
            {list ? (
              <ol>
                {list.data.map((v) => (
                  <li key={v.id}>
                    <Text tone="quiet">
                      <VersionName version={v.version} />, saved{' '}
                      <time dateTime={v.at}>{savedAt(v.at)}</time>
                      {v.id === saved.id && ' (current)'} · principles v
                      {v.principlesVersion}
                    </Text>
                  </li>
                ))}
              </ol>
            ) : (
              <Text tone="quiet">{(versions as ReactNode) ?? 'Loading…'}</Text>
            )}
            {problem && (
              <Text role="alert" size="small" tone="danger" className="mt-2">
                {problem}
              </Text>
            )}
            {list?.nextCursor && (
              <Button
                type="button"
                variant="outline"
                wrap
                className="mt-2"
                disabled={busy}
                onClick={() => void more()}
              >
                {busy ? 'Loading…' : 'Show more'}
              </Button>
            )}
          </Disclosure>
        </div>
      )}
    </Section>
  );
}

const VersionName = ({
  version,
  lower = false,
}: {
  version: number;
  lower?: boolean;
}) => (
  <Text as="b" size="inherit" tone="normal" weight="bold">
    {lower ? 'version' : 'Version'} {version}
  </Text>
);

const PRINCIPLES = 'sharing-principles';

/** "Sharing Principles version 1 (current, published 31 Dec 2026)". */
function principlesName(version: number, all: LegalVersion[] | null): string {
  const known = all?.find((v) => v.version === version);
  const current = all?.every((v) => v.version <= version) && known;
  const detail = known
    ? ` (${current ? 'current, ' : ''}published ${shortDate(known.releaseDate)})`
    : '';
  return `Sharing Principles version ${version}${detail}`;
}

/** The configuration's fields: to change as an Admin, to read as a Moderator. */
export function ConfigFields({
  form,
  saved,
  errors,
  busy,
  principles,
  onChange,
}: {
  form: Form;
  /** The principles the saved version was written against stay on offer, whatever could be read. */
  saved: CurrentConfig | null;
  errors: FormErrors | null;
  busy: boolean;
  /** Every version of the Sharing Principles, newest first; null when they couldn't be read. */
  principles: LegalVersion[] | null;
  /** Missing for a Moderator, who only reads. */
  onChange?: (patch: Partial<Form>) => void;
}) {
  const offered = [
    ...new Set([
      ...(principles ?? []).map((v) => v.version),
      form.principlesVersion,
      ...(saved ? [saved.principlesVersion] : []),
    ]),
  ].sort((a, b) => b - a);
  return (
    <div className="space-y-8">
      <Section id="principles" title="Sharing Principles">
        {onChange ? (
          <Field id="ai-check-principles" hint>
            <FieldLabel>Written against</FieldLabel>
            <Select
              value={String(form.principlesVersion)}
              options={offered.map((v) => ({
                value: String(v),
                label: principlesName(v, principles),
              }))}
              onValueChange={(v) => onChange({ principlesVersion: Number(v) })}
              wrapperClassName="w-full max-w-md"
            />
            <FieldHint className="mt-1.5">
              New principles don’t change this configuration. Publishing them is
              the cue to re-read the guidance below and save a new version.
            </FieldHint>
          </Field>
        ) : (
          <div>
            <Text weight="bold">Written against</Text>
            <Text>{principlesName(form.principlesVersion, principles)}</Text>
          </div>
        )}
        <VersionText
          document={PRINCIPLES}
          version={form.principlesVersion}
          summary={`Read Sharing Principles version ${form.principlesVersion}`}
        />
      </Section>

      <Section id="prompt" title="What the AI is told">
        {onChange ? (
          <Field id="ai-check-prompt" hint error={errors?.prompt}>
            <FieldLabel>System prompt</FieldLabel>
            <FieldHint className="mb-2">
              Sent to the AI before every area’s question. Never shown to the
              public.
            </FieldHint>
            <Textarea
              rows={10}
              value={form.systemPrompt}
              onChange={(e) => onChange({ systemPrompt: e.target.value })}
            />
            <FieldError className="mt-1" />
          </Field>
        ) : (
          <div>
            <Text weight="bold">System prompt</Text>
            <ReadOnly>{form.systemPrompt}</ReadOnly>
          </div>
        )}
      </Section>

      <Section id="areas" title="The areas">
        <Text size="small" tone="quiet">
          {onChange
            ? 'The title is what Moderators see on the bars; the guidance is what the AI is given. Drag a card or press its arrows to reorder, click a title to rename it. Every save is a new version, and earlier ratings keep pointing at the version they used.'
            : 'Each card is one area: its title, as you see it on the bars of the review page, then the guidance the AI is given for it.'}
        </Text>
        {errors?.areas && (
          <Text size="small" tone="danger">
            {errors.areas}
          </Text>
        )}
        {onChange ? (
          <AreaCards
            areas={form.areas}
            errors={errors?.titles ?? {}}
            busy={busy}
            onChange={(areas) => onChange({ areas })}
          />
        ) : (
          <ol className="space-y-4">
            {form.areas.map((area) => (
              <li key={area.id}>
                <Card asChild className="space-y-2 p-4 sm:p-5">
                  <section aria-label={area.title} data-area={area.title}>
                    <Heading level={3} className="[overflow-wrap:anywhere]">
                      {area.title}
                    </Heading>
                    <ReadOnly>{area.guidance}</ReadOnly>
                  </section>
                </Card>
              </li>
            ))}
          </ol>
        )}
      </Section>
    </div>
  );
}

const ReadOnly = ({ children }: { children: string }) => (
  <Text className="whitespace-pre-line [overflow-wrap:anywhere]">
    {children}
  </Text>
);

/** Every saved version, newest first. */
export function useVersions(client: ApiUser, savedId: string | undefined) {
  const [versions, setVersions] = useState<ConfigVersions | ReactNode>(null);
  useEffect(() => {
    if (!savedId) return;
    let gone = false;
    read<ConfigVersions>(client, paths.versions(null)).then(
      (v) => !gone && setVersions(v),
      (err: unknown) =>
        !gone &&
        setVersions(staffProblem(err, 'The versions couldn’t be loaded.')),
    );
    return () => {
      gone = true;
    };
  }, [client, savedId]);
  return { versions, setVersions };
}
