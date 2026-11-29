import {
  PRIVACY_NOTICE_SEEN_KEY,
  privacyNoticeStep,
  readPrivacyNoticeSeen,
  seenAfterShowing,
  writePrivacyNoticeSeen,
} from './privacy-notice-seen';

// The privacy-notice banner (PB-1, PB-2): one number in the browser decides whether it shows.
describe('privacyNoticeStep', () => {
  it('a first visit (nothing kept) shows no banner and keeps the latest', () => {
    expect(privacyNoticeStep(null, 3)).toEqual({
      show: false,
      remember: 3,
    });
  });

  it('every newer version shows the banner', () => {
    expect(privacyNoticeStep(2, 3)).toEqual({
      show: true,
      remember: null,
    });
    expect(privacyNoticeStep(0, 3).show).toBe(true);
  });

  it('the latest already kept (or a newer number) does nothing', () => {
    expect(privacyNoticeStep(3, 3)).toEqual({
      show: false,
      remember: null,
    });
    expect(privacyNoticeStep(4, 3)).toEqual({
      show: false,
      remember: null,
    });
  });

  it('when the latest version is unknown, nothing shows and nothing is kept', () => {
    expect(privacyNoticeStep(null, null)).toEqual({
      show: false,
      remember: null,
    });
    expect(privacyNoticeStep(1, null)).toEqual({
      show: false,
      remember: null,
    });
  });
});

describe('seenAfterShowing', () => {
  it('keeps the version the privacy notice page showed, on a first visit too', () => {
    expect(seenAfterShowing(1, 2)).toBe(2);
    expect(seenAfterShowing(null, 1)).toBe(1);
  });

  it('never lowers the kept number', () => {
    expect(seenAfterShowing(2, 1)).toBeNull();
    expect(seenAfterShowing(2, 2)).toBeNull();
  });
});

describe('the kept number', () => {
  const storage = (value: string | null) => ({
    getItem: (key: string) => (key === PRIVACY_NOTICE_SEEN_KEY ? value : null),
  });

  it('reads a version number', () => {
    expect(readPrivacyNoticeSeen(() => storage('0'))).toBe(0);
    expect(readPrivacyNoticeSeen(() => storage('12'))).toBe(12);
  });

  it.each([null, '', 'x', '-1', '1.5', '01', ' 2'])(
    'treats anything else as nothing kept: %p',
    (value) => {
      expect(readPrivacyNoticeSeen(() => storage(value))).toBeNull();
    },
  );

  it('treats storage that throws as nothing kept, and writing to it changes nothing', () => {
    const blocked = () => {
      throw new Error('SecurityError');
    };
    expect(readPrivacyNoticeSeen(blocked)).toBeNull();
    expect(() => writePrivacyNoticeSeen(blocked, 2)).not.toThrow();
  });

  it('writes the number under its key', () => {
    const set = jest.fn();
    writePrivacyNoticeSeen(() => ({ setItem: set }), 4);
    expect(set).toHaveBeenCalledWith(PRIVACY_NOTICE_SEEN_KEY, '4');
  });
});
