import React from 'react';
import { render, screen } from '@testing-library/react';
import { usePathname } from 'next/navigation';
import { ConsentPrompts } from './consent-prompts';

const replace = jest.fn();
const router = { replace, push: jest.fn() };
jest.mock('next/navigation', () => ({
  usePathname: jest.fn(),
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
}));

const agreed = (version: number, latestVersion: number) => ({
  agreed: { version, agreedAt: '2026-10-26T12:00:00.000Z' },
  latestVersion,
  upToDate: version === latestVersion,
});
const NEVER = { agreed: null, latestVersion: 3, upToDate: false };

let mockAccount: Record<string, unknown>;
jest.mock('@/components/auth/account-bootstrap', () => ({
  termsUpToDate: (account: { termsOfUse: { upToDate: boolean } }) =>
    account.termsOfUse.upToDate,
  useAccountState: () => ({ status: 'ready', account: mockAccount }),
}));

// Here rather than end to end: a page that stays open looks the same as one about to be left, so
// only the redirect itself tells them apart.
describe('someone who must agree to new terms', () => {
  beforeEach(() => {
    mockAccount = {
      termsOfUse: NEVER,
      testimonyConsent: NEVER,
      sharingPrinciples: NEVER,
    };
  });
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

// The step the banner opens, and what it asks for, are end to end (consent.e2e.ts).
describe('the banner about a changed text a story needs (REQ-CON-024, REQ-CON-061)', () => {
  const banner = (
    testimonyConsent: unknown,
    sharingPrinciples: unknown,
    path = '/about',
  ) => {
    mockAccount = {
      termsOfUse: agreed(2, 2),
      testimonyConsent,
      ...(sharingPrinciples !== undefined && { sharingPrinciples }),
    };
    jest.mocked(usePathname).mockReturnValue(path);
    render(<ConsentPrompts />);
    return (
      screen.queryByRole('region')?.getAttribute('aria-label') ??
      screen.queryByRole('heading')?.textContent ??
      null
    );
  };

  it('names the sharing principles when only they changed', () => {
    expect(banner(agreed(3, 3), agreed(0, 1))).toBe(
      'Our sharing principles have changed',
    );
  });

  it('names both when both changed', () => {
    expect(banner(agreed(1, 3), agreed(0, 1))).toBe(
      'Our testimony consent and sharing principles have changed',
    );
  });

  it.each([
    ['both are up to date', agreed(3, 3), agreed(1, 1)],
    ['neither was ever agreed to', NEVER, NEVER],
    [
      'the principles were never agreed to: the share flow asks',
      agreed(3, 3),
      NEVER,
    ],
    // The website can be live before api-user answers with them (WORK-033).
    ['the account says nothing about the principles', agreed(3, 3), undefined],
  ])('is not there when %s', (_, testimony, principles) => {
    expect(banner(testimony, principles)).toBeNull();
  });

  it('never shows on the share page', () => {
    expect(banner(agreed(1, 3), agreed(0, 1), '/share')).toBeNull();
  });
});
