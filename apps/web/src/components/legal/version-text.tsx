'use client';

import { useState } from 'react';
import { TryAgainLaterNotice } from '@/components/errors/try-again-later';
import { DOCUMENT_NAMES, type LegalDocumentName } from '@/lib/legal-text';
import { type Answered, loadAnswered } from '@/lib/load-answered';
import { Button, Disclosure, ScrollBox, Text } from '@heisreal/web-ui';
import { LegalHtml } from './legal-html';

interface Props {
  document: LegalDocumentName;
  version: number;
  /** The words to press: "Read what you agreed to (version 1)". */
  summary: string;
  /** Layout only. */
  className?: string;
}

const readHtml = (body: unknown) => {
  const html = (body as { html?: unknown } | null)?.html;
  return typeof html === 'string' ? html : undefined;
};

/**
 * One version of a legal text, folded under `summary` as `FoldedText` folds the latest: what
 * someone agreed to, which may be an older version. Its words are read only when it is opened.
 */
export function VersionText(props: Props) {
  // Another version starts folded and unread, so words never show under another version's number.
  return <Fold key={`${props.document} ${props.version}`} {...props} />;
}

function Fold({ document, version, summary, className }: Props) {
  const [text, setText] = useState<Answered<string> | 'loading' | null>(null);
  const load = async () => {
    setText('loading');
    setText(
      await loadAnswered(
        `/legal-text?document=${document}&version=${version}`,
        readHtml,
      ),
    );
  };
  return (
    <Disclosure
      variant="long"
      summary={summary}
      className={className}
      data-version-text={document}
      onToggle={(e) => {
        if (e.currentTarget.open && text === null) void load();
      }}
    >
      {text === null || text === 'loading' ? (
        <Text role="status" size="small" tone="quiet">
          Loading…
        </Text>
      ) : text.ok ? (
        <ScrollBox
          label={`The ${DOCUMENT_NAMES[document]}, version ${version}`}
          data-legal-document={document}
          data-legal-text-version={version}
        >
          <LegalHtml html={text.value} />
        </ScrollBox>
      ) : (
        <TryAgainLaterNotice
          role="alert"
          reference={text.reference}
          noAnswer={text.noAnswer}
          onTryAgain={() => void load()}
        >
          {!text.noAnswer && (
            <Button
              variant="outline"
              wrap
              className="mt-3"
              onClick={() => void load()}
            >
              Try again
            </Button>
          )}
        </TryAgainLaterNotice>
      )}
    </Disclosure>
  );
}
