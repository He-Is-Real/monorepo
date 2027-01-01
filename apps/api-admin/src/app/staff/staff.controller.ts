import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationBootstrap,
  Param,
  Put,
  Req,
  Res,
} from '@nestjs/common';
import { PersonSessions } from '@heisreal/auth';
import { DatabaseQueryError, retryOnConflict } from '@heisreal/database';
import { ProblemException } from '@heisreal/http';
import { RequiresRole } from '@heisreal/roles';
import { SecretsService } from '@heisreal/secrets';
import type { Request, Response } from 'express';
import baseline from './baseline-admins.json';
import {
  createStaffClerk,
  STAFF_CLERK,
  type StaffClerk,
  type StaffRole,
} from './staff-clerk';
import { StaffStore } from './staff.store';
import { MAX_TRIES, writeLog } from '@heisreal/logging';
import { note, writeRetryLimit } from '@heisreal/logging/event';

const STAFF_ROLES: readonly StaffRole[] = ['Moderator', 'Admin'];
/** Joel, 2026-11-11: "just enforce @heisreal.today domain emails only". */
const STAFF_EMAIL = /^[a-z0-9._%+-]+@heisreal\.today$/;

/** The baseline admins, from `baseline-admins.json`, lower-case. */
export const BASELINE_ADMINS: readonly string[] = baseline.admins.map((e) =>
  e.toLowerCase(),
);
for (const email of BASELINE_ADMINS) {
  if (!STAFF_EMAIL.test(email)) {
    throw new Error(`baseline-admins.json: not a staff email: ${email}`);
  }
}

/** What a change did to the list. */
export type StaffChange = 'added' | 'changed' | 'removed' | 'unchanged';

/** A change's outcome: what it did to the list, and how many Clerk accounts have the email. */
export interface StaffOutcome {
  change: StaffChange;
  accounts: number;
}

const invalid = (pointer: string, code: string, message: string) =>
  new ProblemException(
    HttpStatus.BAD_REQUEST,
    'validation_failed',
    'Validation failed',
    undefined,
    [{ pointer, code, message }],
  );

/**
 * 400: no Clerk account has this verified email (S-7, Joel 2026-11-11: no invitations; they sign
 * up as an ordinary user first). The Staff page shows the message.
 */
const noAccount = () =>
  invalid(
    '/email',
    'staff_email',
    'Ask them to create an account first, then add them.',
  );

/** 409: the change would leave no Admin (the database refuses it too). */
const lastAdmin = () =>
  new ProblemException(
    HttpStatus.CONFLICT,
    'last_admin',
    'Conflict',
    'There must always be at least one admin. Make someone else an admin first.',
  );

/**
 * 502: Clerk, which holds the roles, couldn't make the change, or couldn't be confirmed to agree
 * with the list afterwards. Saving the person again puts the two in step. `why` is said to staff.
 */
const clerkUnavailable = (why: string) =>
  new ProblemException(
    HttpStatus.BAD_GATEWAY,
    'clerk_unavailable',
    'Bad gateway',
    'The role couldn’t be changed in Clerk.',
    undefined,
    why,
  );

/** The path's email, lower-case, if it is a staff email. */
function staffEmail(raw: string): string {
  const email = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (email.length > 254 || !STAFF_EMAIL.test(email)) {
    throw invalid(
      '/email',
      'staff_email',
      'Only @heisreal.today email addresses can be staff.',
    );
  }
  return email;
}

function staffRole(body: unknown): StaffRole {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalid('', 'invalid_body', 'A JSON object.');
  }
  const b = body as Record<string, unknown>;
  const unknown = Object.keys(b).find((k) => k !== 'role');
  if (unknown) {
    throw invalid(
      `/${unknown}`,
      'unknown_field',
      'Not a field of this command.',
    );
  }
  if (!STAFF_ROLES.includes(b['role'] as StaffRole)) {
    throw invalid('/role', 'invalid_role', 'Moderator or Admin.');
  }
  return b['role'] as StaffRole;
}

/** What a change from `before` to `role` did to the list. */
function changeOf(
  before: StaffRole | null,
  role: StaffRole | null,
): StaffChange {
  if (before === null) return 'added';
  return role === null ? 'removed' : 'changed';
}

/** What the log says when Clerk and the staff list disagree. */
const CLERK_MISMATCH = "Clerk couldn't be made to match the staff list";

const isLastAdmin = (err: unknown) =>
  err instanceof DatabaseQueryError && err.message.includes('staff:last_admin');

/**
 * The staff list and its changes, in this order: Clerk first (the source of truth), then
 * the `staffMember` row. Afterwards (and if the database refuses: the last Admin, a change that
 * overlapped another) Clerk is set again to exactly what the row says, so the two agree.
 */
@Injectable()
export class Staff {
  constructor(
    private readonly store: StaffStore,
    @Inject(STAFF_CLERK) private readonly clerk: StaffClerk,
  ) {}

  list() {
    return this.store.list();
  }

  /**
   * Gives `email` the role `role` (or removes them, `null`) in Clerk, then in the table.
   * `addedBy` names the Admin adding someone new (NONE: the baseline step). Adding or changing a
   * role needs a Clerk account with the verified email (S-7) unless `anyAccount` (the baseline
   * step, which lists them anyway). Throws the API's problems: `validation_failed` (no account),
   * `last_admin`, `clerk_unavailable`.
   */
  async set(
    email: string,
    role: StaffRole | null,
    addedBy: string | null,
    { anyAccount = false }: { anyAccount?: boolean } = {},
  ): Promise<StaffOutcome> {
    const before = await this.store.role(email);
    if (before === role) return this.unchanged(email, role, anyAccount);
    // Checked before Clerk is touched, so the usual refusal changes nothing anywhere. The
    // database checks it again, in the write's own transaction.
    if (before === 'Admin' && (await this.store.admins()) <= 1) {
      throw lastAdmin();
    }

    let accounts: number;
    try {
      ({ count: accounts } = await this.toClerk(email, role));
    } catch (err) {
      // Clerk may have made part of the change: put it back as the table says.
      await this.toClerkAsTable(email);
      throw err;
    }
    // No account had the email, so Clerk changed nothing: refuse before the list does.
    if (role !== null && accounts === 0 && !anyAccount) throw noAccount();
    await this.write(email, role, addedBy);
    // Another change to the same person may have reached Clerk and the table in between, in
    // either order; Clerk is set again to exactly what the table now says, so whichever change
    // finishes last leaves the two agreeing. If that can't be confirmed the request fails (502)
    // even though the table changed: saving the person again makes Clerk agree.
    accounts = await this.toClerkAsTable(email);
    return { change: changeOf(before, role), accounts };
  }

  /** Nothing to change on the list; Clerk is still made to agree (it is the source of truth). */
  private async unchanged(
    email: string,
    role: StaffRole | null,
    anyAccount: boolean,
  ): Promise<StaffOutcome> {
    const accounts = await this.toClerkAsTable(email);
    // Saving a listed role again still needs an account (S-7), or the page would say they're
    // staff when no account has the role. Removal (null) and the baseline step are exempt.
    if (role !== null && accounts === 0 && !anyAccount) throw noAccount();
    return { change: 'unchanged', accounts };
  }

  /** Writes the row; if the database refuses, puts Clerk back as the table still says. */
  private async write(
    email: string,
    role: StaffRole | null,
    addedBy: string | null,
  ): Promise<void> {
    try {
      await retryOnConflict(() => this.store.write(email, role, addedBy), {
        record: `staffMember:${email}`,
      });
    } catch (err) {
      // Put Clerk back as the table still says, then refuse. Only the database's own word says
      // it was the last Admin; a conflict that outlasted its retries is the normal error.
      await this.toClerkAsTable(email);
      if (isLastAdmin(err)) throw lastAdmin();
      throw err;
    }
  }

  /**
   * Sets `email`'s Clerk role to exactly their row's (no row: none), reading the row again after
   * each Clerk change and repeating (a few times) while it moved meanwhile. Returns how many
   * Clerk accounts have the email. Throws
   * `clerk_unavailable` when it can't confirm Clerk agrees: a Clerk call failed, or the row was
   * still moving after the last round.
   */
  private async toClerkAsTable(email: string): Promise<number> {
    let role = await this.store.role(email);
    for (let round = 0; round < 3; round++) {
      let accounts: number;
      try {
        ({ count: accounts } = await this.toClerk(email, role));
      } catch (err) {
        // Saving the person again fixes it.
        clerkMismatch('clerk_call_failed');
        throw err;
      }
      const now = await this.store.role(email);
      if (now === role) return accounts;
      role = now;
    }
    clerkMismatch('role_kept_changing');
    throw clerkUnavailable(`${CLERK_MISMATCH}: role_kept_changing`);
  }

  private async toClerk(email: string, role: StaffRole | null) {
    try {
      return await this.clerk.setRole(email, role);
    } catch (err) {
      // Clerk's answer (its status, or a timeout) is on the event: external.clerk.
      throw clerkUnavailable(err instanceof Error ? err.message : 'error');
    }
  }
}

/**
 * api-admin.yaml, tag Staff: the Staff page's list, for Moderators and Admins,
 * and its changes, for Admins only. A change takes effect when the person's session token
 * is next renewed, within about a minute.
 */
@Controller('v1/admin/staff')
export class StaffController {
  constructor(
    private readonly staff: Staff,
    private readonly people: PersonSessions,
  ) {}

  @Get()
  @RequiresRole('Moderator')
  async list(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'private, no-store');
    const rows = await this.staff.list();
    return {
      data: rows.map((r) => ({
        email: r.email,
        role: r.role,
        addedBy: r.addedBy ?? null,
        addedAt: new Date(r.addedAt).toISOString(),
        baseline: BASELINE_ADMINS.includes(r.email),
      })),
    };
  }

  /**
   * SetStaffRole: add someone with a role, or change their role. They need a Clerk account with
   * the verified email first (S-7).
   */
  @Put(':email')
  @RequiresRole('Admin')
  async put(
    @Req() req: Request,
    @Param('email') rawEmail: string,
    @Body() body: unknown,
  ) {
    const email = staffEmail(rawEmail);
    const role = staffRole(body);
    const { email: by } = await this.people.authenticate(req);
    await this.staff.set(email, role, by ?? null);
    return { id: email, version: null };
  }

  /** RemoveStaffMember: back to a User, in Clerk and on the list (with or without an account). */
  @Delete(':email')
  @RequiresRole('Admin')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('email') rawEmail: string) {
    await this.staff.set(staffEmail(rawEmail), null, null);
  }
}

/**
 * How often, and how long, the baseline step tries before giving up until the next start: three
 * tries 30 s apart, about a minute (the retries rule, kind 2, it was 20 over ten minutes).
 * A database restart outlasts that: the step is then skipped, and the next start of api-admin
 * (every deploy) does it.
 */
const BASELINE_ATTEMPTS = MAX_TRIES;
const BASELINE_RETRY_MS = 30_000;
/** How long start-up waits for it before serving anyway (the rest carries on meanwhile). */
const BASELINE_STARTUP_WAIT_MS = 15_000;

/**
 * Joel, 2026-11-11: "hardcode in the config file a baseline set of admin emails
 * info@heisreal.today and joel@heisreal.today incase we need to reset in the future via pipeline
 * or accidentally lock ourselves out". Each time api-admin starts (so on every deploy), every
 * baseline admin is made Admin on the list, added back if missing, and in Clerk where an account
 * has the email; one with no account yet (S-7: no invitations) is logged, and the next start
 * gives them the role once they have signed up. Nobody else is touched. It runs here, in api-admin, because api-admin already holds the one Clerk client and
 * the table's login; a separate job would need both again. Idempotent: an admin already in
 * place costs one Clerk update. Start-up waits up to 15 s for it, then carries on, trying again
 * (the database may be restarting) 30 s later, three tries in all. It logs what it did.
 */
@Injectable()
export class StaffBaseline implements OnApplicationBootstrap {
  private readonly logger = new Logger(StaffBaseline.name);
  /** Settles when the step has finished, succeeded or not (tests wait for it). */
  done: Promise<void> = Promise.resolve();
  /** The wait between attempts (tests shorten it). */
  retryMs = BASELINE_RETRY_MS;

  constructor(
    private readonly staff: Staff,
    @Inject(STAFF_CLERK) private readonly clerk: StaffClerk,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.clerk.enabled) {
      this.logger.warn(
        'Baseline admins skipped: no Clerk key (CLERK_SECRET_KEY_SECRET)',
      );
      return;
    }
    this.done = this.run();
    await Promise.race([
      this.done,
      new Promise((r) => setTimeout(r, BASELINE_STARTUP_WAIT_MS).unref()),
    ]);
  }

  private async run(): Promise<void> {
    for (let attempt = 1; attempt <= BASELINE_ATTEMPTS; attempt++) {
      try {
        // Counts only: the admins' emails are on the staff list, and a message never holds data
        // (writing-logs skill).
        const counts = { admin_count: 0, added_count: 0, no_account_count: 0 };
        for (const email of BASELINE_ADMINS) {
          const { change, accounts } = await this.staff.set(
            email,
            'Admin',
            null,
            { anyAccount: true },
          );
          counts.admin_count++;
          if (change !== 'unchanged') counts.added_count++;
          // No Clerk account with this email yet: the next start gives it the role once they sign up.
          if (accounts === 0) counts.no_account_count++;
        }
        writeLog(
          'INFO',
          'Baseline admins in place on the staff list, and in Clerk where they have an account',
          { context: StaffBaseline.name, baseline: counts },
        );
        return;
      } catch (err) {
        this.logger.warn(
          `Baseline admins: attempt ${attempt} of ${BASELINE_ATTEMPTS} failed (${err instanceof Error ? err.message : 'error'})`,
        );
        if (attempt < BASELINE_ATTEMPTS) {
          await new Promise((r) => setTimeout(r, this.retryMs).unref());
        }
      }
    }
    // The shared "tries ran out" line (the retries rule); the next start tries again.
    writeRetryLimit({
      what: 'baseline_admins',
      tries: BASELINE_ATTEMPTS,
      then: 'gave_up',
    });
  }
}

@Module({
  controllers: [StaffController],
  providers: [
    {
      provide: STAFF_CLERK,
      inject: [SecretsService],
      useFactory: (secrets: SecretsService) => createStaffClerk(secrets),
    },
    StaffStore,
    Staff,
    StaffBaseline,
  ],
  exports: [STAFF_CLERK],
})
export class StaffModule {}

/**
 * Clerk doesn't match the staff list (saving the person again fixes it): on the request's event,
 * or one line when the start-up baseline runs it.
 */
function clerkMismatch(code: string): void {
  note(
    { error: { type: 'ClerkStaffMismatch', code } },
    {
      severity: 'ERROR',
      message: CLERK_MISMATCH,
    },
  );
}
