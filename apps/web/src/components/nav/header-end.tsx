'use client';

import {
  AccountPopover,
  type HeaderAccount,
  SignInLink,
} from '@/components/auth/account-menu';
import { MobileNav } from '@/components/nav/site-nav';

/**
 * The end of the header's first row, after the theme button: the account area, then the phones'
 * menu button. Nothing before it moves when the page learns who is looking (REQ-ACC-009).
 *
 * From 640 px the account area has one width whatever it holds (nothing while Clerk loads or
 * without JavaScript, "Sign in", or the signed-in control, whose name truncates to fit): 144 px in
 * the two-row header (avatar, a first name of about 8 letters, ▾), where the control starts beside
 * the theme toggle, so a short name leaves its spare room after it, not before it; and 192 px, at
 * the row's end, from 1280 px, where the links share the row: that leaves them room for a staff
 * member's "Admin" link after Donate (Joel, 2026-11-20), with or without a scrollbar. Its width is
 * in rem, so it grows with the text.
 *
 * On phones the theme button sits right beside what follows it: "Sign in" and the menu button, or
 * for a signed-in person the menu button alone, which holds their letter too. Those differ in
 * width, so until the page knows, `looksSignedIn` (the server's guess, signed-in-hint.ts) picks
 * which one's room is held: an unseen "Sign in", or the wider button with an empty circle. A wrong
 * guess only means that the theme and menu buttons move once, when the page knows.
 */
export function HeaderEnd({
  account,
  looksSignedIn,
}: {
  account: HeaderAccount;
  looksSignedIn: boolean;
}) {
  const { status } = account;
  const oneButton =
    status === 'signed-in' || (status === 'loading' && looksSignedIn);
  const signIn = status !== 'none' && !oneButton;
  return (
    <>
      <div
        data-account-slot=""
        className={`${signIn ? 'flex' : 'hidden'} max-w-full shrink-0 justify-end sm:flex sm:w-36 sm:justify-start xl:@min-[78rem]:w-48 xl:@min-[78rem]:justify-end`}
      >
        {account.status === 'signed-in' && <AccountPopover {...account} />}
        {signIn && <SignInLink held={status === 'loading'} />}
      </div>
      <MobileNav account={account} oneButton={oneButton} />
    </>
  );
}
