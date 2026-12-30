import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { useUser } from '@clerk/react';
import { AccountControl } from './account-control';

let mockAuthUserId: string | null = null;

jest.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ prefetch: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

jest.mock('@clerk/react', () => ({
  useUser: jest.fn(),
  useAuth: () => ({ userId: mockAuthUserId, getToken: async () => null }),
  SignInButton: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="clerk-sign-in">{children}</div>
  ),
  SignOutButton: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="clerk-sign-out">{children}</div>
  ),
}));

const mockUseUser = useUser as unknown as jest.Mock;

beforeAll(() => {
  // jsdom has no matchMedia: a window that never changes width.
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
});

describe('AccountControl', () => {
  it('falls back to the email address when there is no name', () => {
    mockUseUser.mockReturnValue({
      isLoaded: true,
      isSignedIn: true,
      user: {
        fullName: null,
        firstName: null,
        primaryEmailAddress: { emailAddress: 'ann@example.com' },
      },
    });
    render(<AccountControl looksSignedIn={false} />);
    expect(
      screen.getByRole('button', { name: 'Account: ann@example.com' }),
    ).toBeTruthy();
  });
});

describe('what the submit flow kept in the tab, for anyone but the person signed in now', () => {
  const keep = () => {
    window.sessionStorage.setItem(
      'heisreal:share:user_a:new',
      '{"local":"words"}',
    );
    window.sessionStorage.setItem('heisreal:share:user_a:submit:d1', '{}');
    window.sessionStorage.setItem('heisreal:share:user_b:new', '{}');
    window.sessionStorage.setItem('theme', 'dark');
  };
  const left = () =>
    Object.keys(window.sessionStorage)
      .filter((k) => k.startsWith('heisreal:share:'))
      .sort();
  const signedIn = (id: string) => ({
    isLoaded: true,
    isSignedIn: true,
    user: { fullName: id, firstName: id, primaryEmailAddress: null },
  });
  afterEach(() => {
    mockAuthUserId = null;
    window.sessionStorage.clear();
  });

  // Real Clerk's sign-out leaves the page before it reports anyone signed out, so this never
  // waits to see the change: the first render of the next page is enough.
  it('a page that loads with nobody signed in forgets everyone’s', () => {
    keep();
    mockAuthUserId = null;
    mockUseUser.mockReturnValue({ isLoaded: true, isSignedIn: false });
    render(<AccountControl looksSignedIn={false} />);
    expect(left()).toEqual([]);
    expect(window.sessionStorage.getItem('theme')).toBe('dark');
  });

  it('nothing is forgotten while Clerk is still loading', () => {
    keep();
    mockUseUser.mockReturnValue({ isLoaded: false });
    render(<AccountControl looksSignedIn={false} />);
    expect(left()).toHaveLength(3);
  });

  it.each([
    ['the account menu', 'Account: user_b'],
    ['the phone menu', 'Menu and account: user_b'],
  ])(
    'Sign out in %s forgets them on the click, before Clerk signs out (REQ-ACC-011)',
    (_menu, button) => {
      mockAuthUserId = 'user_b';
      mockUseUser.mockReturnValue(signedIn('user_b'));
      render(<AccountControl looksSignedIn={false} />);
      keep(); // written after the page loaded, e.g. by the submit flow
      fireEvent.click(screen.getByRole('button', { name: button }));
      fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
      expect(left()).toEqual([]);
    },
  );
});
