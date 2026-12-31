import { Disclosure } from '@heisreal/web-ui';
import { LegalMarkdown } from '@/components/legal/legal-markdown';
import { markdownSections } from '@/lib/markdown';

/**
 * The preparation guidelines, on /get-ready and in the admin editor's preview: each `##` heading
 * is a subject that opens on its words. Words before the first heading show above the subjects.
 */
export function Guidelines({ text }: { text: string }) {
  const { intro, sections } = markdownSections(text);
  return (
    <>
      {intro && <LegalMarkdown text={intro} topLevel={4} />}
      {sections.map(({ heading, body }, i) => (
        // Two subjects may share a name, so the place is part of the key.
        <Disclosure key={`${i} ${heading}`} summary={heading}>
          <LegalMarkdown text={body} topLevel={4} />
        </Disclosure>
      ))}
    </>
  );
}
