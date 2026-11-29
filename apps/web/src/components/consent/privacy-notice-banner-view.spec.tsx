import React from 'react';
import { act, render, screen } from '@testing-library/react';
import {
  PrivacyNoticeBannerView,
  PrivacyNoticeShown,
} from './privacy-notice-banner-view';
import { PRIVACY_NOTICE_SEEN_KEY } from '@/lib/privacy-notice-seen';
import { resetPrivacyNoticeStoreForTests } from '@/lib/privacy-notice-store';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({
    href,
    children,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

// The privacy-notice banner (PB-1, PB-2) with the privacy notice page's own acknowledgement.
// Both cases need a new version published, or two saved reads filled at different times, between
// two renders of one page: the e2e stubs serve fixed versions, so they run here, against the real
// store and the browser's local storage.

const kept = () => window.localStorage.getItem(PRIVACY_NOTICE_SEEN_KEY);
const bannerShown = () =>
  screen.queryByRole('heading', { name: 'Our privacy notice has changed' }) !==
  null;

/** A new page load: storage as given, nothing read yet. */
function load(seen: string | null) {
  window.localStorage.clear();
  if (seen !== null) window.localStorage.setItem(PRIVACY_NOTICE_SEEN_KEY, seen);
  resetPrivacyNoticeStoreForTests();
}

describe('the privacy notice page keeps the version it showed', () => {
  it('after a new version, moving to /privacy without a full load keeps that version', async () => {
    // Loaded at version 1; version 2 is then published; the header still holds 1.
    load('1');
    const { rerender, unmount } = render(
      <PrivacyNoticeBannerView latest={1} />,
    );
    expect(bannerShown()).toBe(false);

    // The footer link to /privacy: the page renders version 2 under the same header.
    await act(async () => {
      rerender(
        <>
          <PrivacyNoticeBannerView latest={1} />
          <PrivacyNoticeShown version={2} />
        </>,
      );
    });
    expect(kept()).toBe('2');
    unmount();

    // The next full load reads version 2: no banner, as the person has seen it.
    resetPrivacyNoticeStoreForTests();
    render(<PrivacyNoticeBannerView latest={2} />);
    expect(bannerShown()).toBe(false);
  });

  it('when the header reads a newer version than the page shows, only the shown one is kept', async () => {
    // One response: the header's read says 2, the page's (older) read shows 1.
    load('0');
    await act(async () => {
      render(
        <>
          <PrivacyNoticeBannerView latest={2} />
          <PrivacyNoticeShown version={1} />
        </>,
      );
    });
    expect(kept()).toBe('1');
    // Version 2 was never shown here, so the banner still says the notice has changed.
    expect(bannerShown()).toBe(true);
  });

  it('never lowers the kept number', async () => {
    load('2');
    await act(async () => {
      render(<PrivacyNoticeShown version={1} />);
    });
    expect(kept()).toBe('2');
  });

  it('a first visit to /privacy keeps the version shown', async () => {
    load(null);
    await act(async () => {
      render(<PrivacyNoticeShown version={1} />);
    });
    expect(kept()).toBe('1');
  });
});

describe('the banner', () => {
  it('OK keeps the latest and hides it', async () => {
    load('0');
    render(<PrivacyNoticeBannerView latest={1} />);
    expect(bannerShown()).toBe(true);
    await act(async () => {
      screen.getByRole('button', { name: 'OK' }).click();
    });
    expect(kept()).toBe('1');
    expect(bannerShown()).toBe(false);
  });
});
