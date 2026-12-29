import { createHmac, generateKeyPairSync } from 'node:crypto';
import { newTestClerk, signRs256, TEST_AUTHORIZED_PARTY } from '../testing';
import { parseClerkConfig } from './clerk-config';
import { ClerkTokenError, verifyClerkToken } from './clerk-token';

const clerk = newTestClerk();
const config = parseClerkConfig({
  issuer: clerk.issuer,
  publicKeyPem: clerk.publicKeyPem,
  authorizedParties: `${TEST_AUTHORIZED_PARTY},https://web-abc-nw.a.run.app`,
});
const now = () => Math.floor(Date.now() / 1000);

function refused(token: string, at?: number) {
  try {
    verifyClerkToken(token, config, at);
  } catch (err) {
    if (err instanceof ClerkTokenError) return err.reason;
    throw err;
  }
  throw new Error('the token was accepted');
}

const b64 = (v: unknown) =>
  Buffer.from(JSON.stringify(v)).toString('base64url');

describe('verifyClerkToken', () => {
  it('accepts a valid session token and returns the user id, role, session, expiry and the token itself', () => {
    const exp = Math.floor(Date.now() / 1000) + 300;
    const token = clerk.token('user_ann', { role: 'Moderator', exp });
    expect(verifyClerkToken(token, config)).toEqual({
      clerkUserId: 'user_ann',
      role: 'Moderator',
      sessionId: 'sess_test',
      expiresAt: exp,
      token,
      email: 'ann@heisreal.today',
    });
  });

  it('counts a Moderator or Admin role only with a verified @heisreal.today email; else a User (S-5)', () => {
    const role = (claims: Record<string, unknown>) =>
      verifyClerkToken(clerk.token('user_ann', claims), config).role;
    for (const staff of ['Moderator', 'Admin']) {
      expect(
        role({
          role: staff,
          email: 'Ann@HeIsReal.today',
          email_verified: true,
        }),
      ).toBe(staff);
      for (const claims of [
        { email: 'ann@gmail.com', email_verified: true },
        { email: 'ann@heisreal.today', email_verified: false },
        { email: 'ann@heisreal.today.evil.com', email_verified: true },
        { email: 'ann@sub.heisreal.today', email_verified: true },
        { email: undefined, email_verified: undefined },
      ]) {
        expect(role({ role: staff, ...claims }), JSON.stringify(claims)).toBe(
          'User',
        );
      }
    }
    // Viewer and User are unchanged by any email.
    expect(role({ role: 'Viewer', email: 'ann@gmail.com' })).toBe('Viewer');
    expect(role({ role: 'User', email: undefined })).toBe('User');
  });

  it('carries the email, lower-case, only when the token says it is verified', () => {
    const email = (claims: Record<string, unknown>) =>
      verifyClerkToken(clerk.token('user_ann', claims), config).email;
    expect(email({ email: 'Ann@HeIsReal.today', email_verified: true })).toBe(
      'ann@heisreal.today',
    );
    expect(email({ email: 'ann@heisreal.today', email_verified: false })).toBe(
      undefined,
    );
    expect(email({ email: 'ann@heisreal.today' })).toBe(undefined);
    expect(email({ email: 'not an email', email_verified: true })).toBe(
      undefined,
    );
  });

  it('refuses a token that names no Clerk session (missing or malformed sid)', () => {
    expect(refused(clerk.token('user_ann', { sid: undefined }))).toBe(
      'session',
    );
    expect(refused(clerk.token('user_ann', { sid: '../users/x' }))).toBe(
      'session',
    );
  });

  it('accepts every allowed origin in azp', () => {
    const token = clerk.token('user_ann', {
      azp: 'https://web-abc-nw.a.run.app',
    });
    expect(verifyClerkToken(token, config).clerkUserId).toBe('user_ann');
  });

  describe('time claims (5 s clock skew)', () => {
    // The clock stands still, so signing and checking read the same time.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('refuses an expired token', () => {
      expect(refused(clerk.token('user_ann', { exp: now() - 6 }))).toBe(
        'expired',
      );
    });

    it('allows a token that expired within the clock skew, and no more', () => {
      const exp = now();
      const token = clerk.token('user_ann', { exp });
      expect(verifyClerkToken(token, config, exp + 4).clerkUserId).toBe(
        'user_ann',
      );
      expect(refused(token, exp + 5)).toBe('expired');
    });

    it('refuses a token that is not valid yet (nbf), beyond the skew', () => {
      expect(refused(clerk.token('user_ann', { nbf: now() + 30 }))).toBe(
        'not_yet_valid',
      );
    });

    it('refuses a token issued in the future', () => {
      expect(refused(clerk.token('user_ann', { iat: now() + 30 }))).toBe(
        'issued_in_future',
      );
    });

    it('accepts the stand-in’s own token on a clock two minutes ahead or behind, as a developer machine’s can jump', () => {
      const signed = now();
      const token = clerk.token('user_ann');
      for (const seconds of [signed + 120, signed - 120]) {
        expect(verifyClerkToken(token, config, seconds).clerkUserId).toBe(
          'user_ann',
        );
      }
    });

    it('requires exp and nbf', () => {
      expect(refused(clerk.token('user_ann', { exp: undefined }))).toBe(
        'malformed',
      );
      expect(refused(clerk.token('user_ann', { nbf: undefined }))).toBe(
        'malformed',
      );
      expect(refused(clerk.token('user_ann', { exp: '9999999999' }))).toBe(
        'malformed',
      );
    });
  });

  it('refuses another instance (wrong iss)', () => {
    expect(
      refused(
        clerk.token('user_ann', { iss: 'https://other.clerk.accounts.dev' }),
      ),
    ).toBe('issuer');
    expect(refused(clerk.token('user_ann', { iss: undefined }))).toBe('issuer');
  });

  it('refuses a token minted for another origin (wrong or missing azp)', () => {
    expect(
      refused(clerk.token('user_ann', { azp: 'https://evil.example' })),
    ).toBe('authorized_party');
    expect(
      refused(clerk.token('user_ann', { azp: 'http://localhost:3001' })),
    ).toBe('authorized_party');
    expect(refused(clerk.token('user_ann', { azp: undefined }))).toBe(
      'authorized_party',
    );
  });

  describe('signature', () => {
    it('refuses a token signed by another key', () => {
      const other = newTestClerk();
      expect(refused(other.token('user_ann'))).toBe('signature');
    });

    it('refuses a tampered payload', () => {
      const [h, payload, s] = clerk.token('user_ann').split('.');
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
      const forged = b64({ ...claims, role: 'Admin' });
      expect(refused(`${h}.${forged}.${s}`)).toBe('signature');
    });

    it('refuses alg none and HS256 signed with the public key (algorithm confusion)', () => {
      const claims = JSON.parse(
        Buffer.from(
          clerk.token('user_ann').split('.')[1],
          'base64url',
        ).toString(),
      );
      expect(refused(`${b64({ alg: 'none' })}.${b64(claims)}.x`)).toBe(
        'algorithm',
      );
      const input = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}`;
      const mac = createHmac('sha256', clerk.publicKeyPem)
        .update(input)
        .digest('base64url');
      expect(refused(`${input}.${mac}`)).toBe('algorithm');
    });

    it('refuses embedded keys in the header (jwk, jku)', () => {
      const { privateKey, publicKey } = generateKeyPairSync('rsa', {
        modulusLength: 2048,
      });
      const claims = { sub: 'user_ann', role: 'User' };
      const token = signRs256(claims, privateKey, {
        alg: 'RS256',
        jwk: publicKey.export({ format: 'jwk' }),
      });
      expect(refused(token)).toBe('malformed');
    });
  });

  describe('role claim (D1)', () => {
    it('refuses a token without the role claim', () => {
      expect(refused(clerk.token('user_ann', { role: undefined }))).toBe(
        'role',
      );
    });

    it('refuses an unknown or non-string role', () => {
      expect(refused(clerk.token('user_ann', { role: 'admin' }))).toBe('role');
      expect(refused(clerk.token('user_ann', { role: null }))).toBe('role');
      expect(refused(clerk.token('user_ann', { role: ['Admin'] }))).toBe(
        'role',
      );
    });
  });

  it('refuses a pending session (sts) and a subject that is not a Clerk user id', () => {
    expect(refused(clerk.token('user_ann', { sts: 'pending' }))).toBe(
      'session_status',
    );
    expect(refused(clerk.token('org_x'))).toBe('subject');
    expect(refused(clerk.token('user_ann', { sub: 42 }))).toBe('subject');
  });

  it('refuses malformed input before checking anything else', () => {
    for (const bad of [
      '',
      'abc',
      'a.b',
      'a.b.c.d',
      'a!.b.c',
      'x'.repeat(9000),
    ]) {
      expect(refused(bad)).toBe('malformed');
    }
    expect(refused(`${b64([1])}.${b64({})}.sig`)).toBe('malformed');
  });
});
