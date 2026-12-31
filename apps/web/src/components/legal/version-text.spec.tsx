import { fireEvent, render, screen } from '@testing-library/react';
import { loadAnswered } from '@/lib/load-answered';
import { VersionText } from './version-text';

jest.mock('@/lib/load-answered', () => ({ loadAnswered: jest.fn() }));

// Here rather than end to end: the version changes under an open page only when a story is sent
// again with a newer consent while someone is reading it.
it('never shows one version’s words under another’s number (REQ-MOD-191)', async () => {
  jest.mocked(loadAnswered).mockImplementation(async (href) => ({
    ok: true,
    value: `<p>Words of ${href.slice(-9)}</p>`,
  }));
  const text = (version: number) => (
    <VersionText
      document="social-media-sharing-consent"
      version={version}
      summary={`Read version ${version}`}
    />
  );
  const open = () => {
    const details = screen.getByRole('group') as HTMLDetailsElement;
    details.open = true;
    fireEvent(details, new Event('toggle'));
  };
  const { rerender } = render(text(0));
  open();
  await screen.findByText('Words of version=0');
  rerender(text(1));
  expect(screen.queryByText('Words of version=0')).toBeNull();
  open();
  await screen.findByText('Words of version=1');
});
