import {
  agreementFor,
  storyAgreementsAsked,
  storyAgreementsNeeded,
} from './agreements';
import { type Account, ApiUserProblem } from './api-user';

const at = (version: number | null, latestVersion: number) => ({
  agreed:
    version === null ? null : { version, agreedAt: '2026-10-26T12:00:00.000Z' },
  latestVersion,
  upToDate: version === latestVersion,
});
const needed = (account: object) =>
  storyAgreementsNeeded({ termsOfUse: at(0, 0), ...account } as Account);

describe('what a person still agrees to before a story (REQ-CON-012, REQ-CON-061)', () => {
  it('asks for the testimony consent, then the sharing principles', () => {
    expect(
      needed({ testimonyConsent: at(null, 3), sharingPrinciples: at(null, 1) }),
    ).toEqual([
      { document: 'testimony-consent', agreed: null },
      { document: 'sharing-principles', agreed: null },
    ]);
  });

  it('asks only for the one that isn’t up to date, with the version agreed before', () => {
    expect(
      needed({ testimonyConsent: at(3, 3), sharingPrinciples: at(0, 1) }),
    ).toEqual([{ document: 'sharing-principles', agreed: at(0, 1).agreed }]);
  });

  // The website can be live before api-user answers with them (WORK-033).
  it('asks nothing about the sharing principles when the account doesn’t mention them', () => {
    expect(needed({ testimonyConsent: at(3, 3) })).toEqual([]);
  });
});

describe('what the consent step asks after a save was refused (REQ-CON-024)', () => {
  const asked = (testimony: number, principles: number) =>
    storyAgreementsAsked({
      termsOfUse: at(0, 0),
      testimonyConsent: at(testimony, 3),
      sharingPrinciples: at(principles, 1),
    } as Account).map((a) => a.document);

  it('only the text that changed', () => {
    expect(asked(3, 0)).toEqual(['sharing-principles']);
  });

  it('both when the account needs neither by now, never an empty step', () => {
    expect(asked(3, 1)).toEqual(['testimony-consent', 'sharing-principles']);
  });
});

describe('the text a refusal asks for (REQ-CON-025)', () => {
  const refused = (code: string) =>
    agreementFor(new ApiUserProblem({ status: 403, title: 'Forbidden', code }));

  it.each([
    ['terms_agreement_required', 'terms-of-use'],
    ['testimony_consent_required', 'testimony-consent'],
    ['sharing_principles_required', 'sharing-principles'],
  ])('%s asks for the %s', (code, document) => {
    expect(refused(code)).toBe(document);
  });

  it('no text for any other refusal or failure', () => {
    expect(refused('not_yours')).toBeNull();
    expect(agreementFor(new Error('offline'))).toBeNull();
  });
});
