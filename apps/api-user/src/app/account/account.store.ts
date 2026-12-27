import { recordText, retryOnConflict, runQuery } from '@heisreal/database';
import type { SurrealQueryable } from 'surrealdb';
import {
  AGREEMENTS,
  type AgreementName,
  agreementOf,
  agreementRefusalOf,
  type Agreements,
  type AgreementState,
} from './agreements';

/** The contract's `Account` (components.yaml). */
export interface Account extends Agreements {
  id: string;
  version: null;
  role: string;
  createdAt: string;
}

/**
 * The signed-in person's account, read in their own session, with `role` from their verified
 * token.
 */
export async function readAccount(
  person: SurrealQueryable,
  role: string,
): Promise<Account> {
  const [user] = (await runQuery(
    person,
    'SELECT <string> record::id(id) AS id, createdAt FROM ONLY $auth',
  )) as [{ id: string; createdAt: string } | undefined];
  // The session opened as this person, so their row exists; checked anyway, fail closed.
  if (!user) throw new Error('The signed-in person’s user row is missing');
  return {
    id: user.id,
    version: null,
    role,
    createdAt: new Date(user.createdAt).toISOString(),
    // Plan 4e: whether the person must agree to the terms of use before using the account,
    // and to the testimony consent before their next story (the database's own pointers).
    ...(await readAgreements(person)),
  };
}

interface RawAgreements {
  terms?: number | null;
  termsAt?: string | null;
  termsLatest?: number | null;
  testimony?: number | null;
  testimonyAt?: string | null;
  testimonyLatest?: number | null;
}

/** The person's two pointers and the latest version of each text, read in their own session. */
const AGREEMENTS_SQL = `
  LET $u = (SELECT termsOfUse, termsOfUseAgreedAt, testimonyConsent, testimonyConsentAgreedAt
    FROM ONLY $auth);
  LET $tl = fn::legal::latest('termsOfUseAgreement');
  LET $cl = fn::legal::latest('testimonyConsent');
  RETURN {
    terms: IF $u.termsOfUse != NONE { record::id($u.termsOfUse) },
    termsAt: $u.termsOfUseAgreedAt,
    termsLatest: IF $tl != NONE { record::id($tl) },
    testimony: IF $u.testimonyConsent != NONE { record::id($u.testimonyConsent) },
    testimonyAt: $u.testimonyConsentAgreedAt,
    testimonyLatest: IF $cl != NONE { record::id($cl) }
  };`;

function stateOf(
  version: number | null | undefined,
  at: string | null | undefined,
  latest: number | null | undefined,
): AgreementState {
  // Every environment has version 0 of each text (data/0009); fail closed without one.
  if (typeof latest !== 'number') {
    throw new Error('A legal text has no version to agree to');
  }
  const agreed = agreementOf(version, at);
  return {
    agreed,
    latestVersion: latest,
    upToDate: agreed?.version === latest,
  };
}

/** Where the person stands with the terms of use and the testimony consent (`Account`). */
async function readAgreements(person: SurrealQueryable): Promise<Agreements> {
  const r = (await runQuery(person, AGREEMENTS_SQL)).at(-1) as RawAgreements;
  return {
    termsOfUse: stateOf(r.terms, r.termsAt, r.termsLatest),
    testimonyConsent: stateOf(r.testimony, r.testimonyAt, r.testimonyLatest),
  };
}

/**
 * Command `Agree`, in the person's own session: points their `user` row at `version` of the
 * text, with the database's time. Only the latest version can be agreed to (the database's own
 * rule too, fn::legal::check_pointer): an older one is `409 agreement_version_changed`, so the
 * page fetches the latest and shows what changed. Agreeing to the version already agreed
 * changes nothing (a second write would move the time). Answers the new `AgreementState`.
 */
export async function agree(
  person: SurrealQueryable,
  user: unknown,
  name: AgreementName,
  version: number,
): Promise<AgreementState> {
  const { pointer, table } = AGREEMENTS[name];
  try {
    await retryOnConflict(
      () =>
        runQuery(
          person,
          `BEGIN TRANSACTION;
         LET $v = type::record($table, $version);
         IF $v != fn::legal::latest($table) {
           THROW 'agreement_version_changed: a newer version was saved since the page showed this one';
         };
         IF (SELECT VALUE ${pointer} FROM ONLY $auth) != $v {
           UPDATE $auth SET ${pointer} = $v, ${pointer}AgreedAt = time::now() RETURN NONE;
         };
         COMMIT TRANSACTION;`,
          { table, version },
        ),
      // The person's own `user` row, which two saves of theirs both write.
      { record: recordText(user) },
    );
  } catch (err) {
    throw agreementRefusalOf(err) ?? err;
  }
  const state = await readAgreements(person);
  return name === 'terms-of-use' ? state.termsOfUse : state.testimonyConsent;
}
