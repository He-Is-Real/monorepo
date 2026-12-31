import React from 'react';
import { render } from '@testing-library/react';
import { usePathname } from 'next/navigation';
import { ConsentPrompts } from './consent-prompts';

const replace = jest.fn();
const router = { replace, push: jest.fn() };
jest.mock('next/navigation', () => ({
  usePathname: jest.fn(),
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
}));

// Signed in, and the terms have changed since they agreed.
jest.mock('@/components/auth/account-bootstrap', () => ({
  termsUpToDate: () => false,
  useAccountState: () => ({
    status: 'ready',
    account: {
      termsOfUse: { agreed: null, latestVersion: 2, upToDate: false },
      testimonyConsent: { agreed: null, latestVersion: 3, upToDate: false },
    },
  }),
}));

// Here rather than end to end: a page that stays open looks the same as one about to be left, so
// only the redirect itself tells them apart.
describe('someone who must agree to new terms', () => {
  const open = (path: string) => {
    replace.mockClear();
    jest.mocked(usePathname).mockReturnValue(path);
    render(<ConsentPrompts />);
  };

  it.each([
    '/privacy',
    '/privacy/versions/0',
    '/terms',
    '/terms/versions/1',
    '/testimony-consent',
    '/testimony-consent/versions/1',
    '/social-media-sharing-consent',
    '/social-media-sharing-consent/versions/1',
  ])('can still read %s (REQ-CON-045)', (path) => {
    open(path);
    expect(replace).not.toHaveBeenCalled();
  });

  it('is taken to the terms step from any other page (REQ-CON-023)', () => {
    open('/about');
    expect(replace).toHaveBeenCalledWith(
      '/consent/terms?redirect_url=%2Fabout',
    );
  });
});
