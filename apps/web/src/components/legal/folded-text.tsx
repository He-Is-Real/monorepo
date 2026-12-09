'use client';

import { useState } from 'react';
import { Disclosure, Switch } from '@heisreal/web-ui';
import type { RedlineItem } from '@/lib/redline';
import { LegalHtml } from './legal-html';
import { Redline } from './redline';

/**
 * A text a person agrees to, folded away under "Read the <name> (version N)" (the folded-texts
 * mockups): opened, the latest version in full. When the person last saw or agreed to an older
 * version (`since`, with `changes`), a switch above the text, off at first, shows what changed
 * instead. Nothing about it is kept (CL3): a new visit, or a new key after a newer version was
 * saved meanwhile (CL1), starts folded with the switch off.
 */
export function FoldedText({
  document,
  name,
  version,
  html,
  since,
  changes,
  className,
}: {
  /** Which text, for the page's own checks (`data-legal-document`). */
  document: string;
  /** The text's name as people read it: "terms of use". */
  name: string;
  version: number;
  html: string;
  /** The older version `changes` start from; null when there is none. */
  since: number | null;
  /** What changed from `since` to `version`. */
  changes: RedlineItem[] | null;
  /** Layout only. */
  className?: string;
}) {
  const [showChanges, setShowChanges] = useState(false);
  const offered = since !== null && since < version && !!changes;
  return (
    <Disclosure
      variant="long"
      summary={`Read the ${name} (version ${version})`}
      data-folded-text={document}
      className={className}
    >
      {offered && (
        <Switch
          checked={showChanges}
          onCheckedChange={setShowChanges}
          className="mb-3"
        >
          Show what changed since version {since}
        </Switch>
      )}
      {offered && showChanges ? (
        <Redline items={changes} label={`What changed in the ${name}`} />
      ) : (
        <div data-legal-document={document} data-legal-text-version={version}>
          <LegalHtml html={html} />
        </div>
      )}
    </Disclosure>
  );
}
