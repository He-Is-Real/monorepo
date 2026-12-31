import { execFile } from 'node:child_process';
import { createHash, createPrivateKey, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AuthProvider, Surreal, type SurrealQueryable } from 'surrealdb';
import {
  clerkClaims,
  type ClerkTokenOptions,
  newSigningKeys,
  signRs256,
  type SigningKeys,
} from './jwt';
import { surrealTestLogin } from './login';

/**
 * A test that runs migrations gets this much time for each one (a Vitest test timeout, not an
 * assertion): each run starts the Python runner and re-applies the whole schema, so how long it
 * takes depends on the machine and what else runs on it, not on the behaviour checked.
 */
export const MIGRATION_TIMEOUT_MS = 60_000;

export const SCHEMA_DIR = join(__dirname, '../../schema');
/** The migrate Job's runner: the tests apply the schema with it, exactly as the Job does. */
export const RUNNER = join(SCHEMA_DIR, 'migrate.py');
export const IDENTITY_CHECK = join(
  __dirname,
  '../../../../infra/k8s/surrealdb/base/identity_check.py',
);

export const SERVICES = [
  'api_public_read',
  'api_user',
  'api_admin',
  'workflow',
  'housekeeping',
] as const;
export type ServiceName = (typeof SERVICES)[number];

export type Row = Record<string, unknown>;

export const sha256 = (text: string) =>
  createHash('sha256').update(text).digest('hex');

/** The parameters OpenTofu passes the runner (params.json); null = not available yet. */
export interface MigrationParams {
  clerk_jwt_public_key: string | null;
  /** The identity config that must be verified first (GKE); null = don't check */
  identity_hash: string | null;
  /** The environment OpenTofu migrates ('dev', ...); null = not given. */
  environment: string | null;
  /** The dev database reset's name (dev only; migrate.py); absent or null = none. */
  dev_database_reset?: string | null;
}

export interface MigrationSummary {
  schemaStatements: number;
  clerk: boolean;
  applied: string[];
  alreadyApplied: string[];
  /** The fencing token this run took from the database */
  token: number;
  bundle: string;
  /** The dev database reset this run carried out, if any */
  reset: string | null;
}

export interface MigrationRun {
  exitCode: number;
  output: string;
  summary?: MigrationSummary;
}

export interface MigrationOptions {
  /** A bundle directory (default: libs/database/schema itself). */
  bundleDir?: string;
  /** The runner (default: this bundle's migrate.py; an older release's for upgrade tests). */
  runner?: string;
  /** Extra environment, e.g. MIGRATE_EXPECT_USERS as the Job sets it. */
  env?: Record<string, string>;
  /** Called with the runner's output as it arrives (to act at a given step). */
  onOutput?: (chunk: string) => void;
  /** With MIGRATE_TEST_PAUSE_BEFORE=<step> in `env`: lets the paused runner go on. */
  resume?: Promise<void>;
  /**
   * Defence-in-depth tests only: run the real runner with its grammar check switched off (the
   * statement count stays), to see what happens when a dangerous script gets past it.
   */
  bypassGrammar?: boolean;
}

const BYPASS_GRAMMAR = `
import importlib.util, sys
spec = importlib.util.spec_from_file_location("migrate", sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
real_scan = m.scan
m.scan = lambda text, mode="data": (real_scan(text, "runner")[0], [])
sys.argv = sys.argv[1:]
sys.exit(m.main())
`;

/**
 * From now on every query on `db` whose text contains `text` fails, as when the database doesn't
 * answer; call what it returns to put it right. Not a `vi.spyOn`: a query runs when it is
 * awaited, and a spy awaits what its mock returns, so each query would run twice.
 */
export function failQueries(db: Surreal, text: string): () => void {
  const query = db.query.bind(db) as (...args: unknown[]) => unknown;
  db.query = ((...args: unknown[]) => {
    if (String(args[0]).includes(text)) {
      throw new Error('The database did not answer');
    }
    return query(...args);
  }) as typeof db.query;
  return () => {
    // The class's own method again.
    delete (db as Partial<Surreal>).query;
  };
}

/** Runs SurrealQL and returns every statement's result as JSON; throws on the first error. */
export async function run(
  db: SurrealQueryable,
  sql: string,
  vars?: Record<string, unknown>,
): Promise<unknown[]> {
  return (await db.query(sql, vars).json().collect()) as unknown[];
}

/**
 * The last statement's result, as an array of rows (empty when nothing matched or was allowed).
 * A denied write also answers empty, so a test of one asserts the empty result AND reads the row
 * back as the migrator: unchanged, or absent.
 */
export async function rows<T = Row>(
  db: SurrealQueryable,
  sql: string,
  vars?: Record<string, unknown>,
): Promise<T[]> {
  const results = await run(db, sql, vars);
  const last = results[results.length - 1];
  if (last === undefined || last === null) return [];
  return (Array.isArray(last) ? last : [last]) as T[];
}

export type Outcome =
  { ok: true; result: unknown } | { ok: false; error: string };

/** The last statement's outcome, without throwing: for asserting on refusals. */
export async function outcome(
  db: SurrealQueryable,
  sql: string,
  vars?: Record<string, unknown>,
): Promise<Outcome> {
  try {
    const responses = await db.query(sql, vars).json().responses();
    const errors = responses.flatMap((r) =>
      r.success ? [] : [String(r.error?.message ?? r.error)],
    );
    if (errors.length) {
      // In a failed transaction every other statement reports "not executed"; surface the
      // root cause (surrealdb.js 2.0.x's collect() throws the first, unhelpful, one).
      const NOT_RUN = 'not executed due to a failed transaction';
      return {
        ok: false,
        error: errors.find((e) => !e.includes(NOT_RUN)) ?? errors[0],
      };
    }
    const last = responses[responses.length - 1];
    return { ok: true, result: last?.success ? last.result : undefined };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * One isolated namespace/database per test file, with the schema and seeds applied by an
 * OWNER `migrator` system user (as the migration Job will), and one `service` record per
 * service with a random password (argon2-hashed in the database).
 */
/** The theme TestDatabase.create gives every migrated database (in Other); drafts carry it. */
export const COMMON_THEME = 'theme:common';

/** TestDatabase.saved(): a database's logins and keys, to reconnect to it in a later run. */
export interface SavedTestDatabase {
  namespace: string;
  database: string;
  migratorPassword: string;
  backupPassword: string;
  servicePasswords: [ServiceName, string][];
  publicKeyPem: string;
  privateKeyPem: string;
}

export class TestDatabase {
  readonly keys: SigningKeys = newSigningKeys();
  readonly migratorPassword = randomBytes(18).toString('hex');
  readonly backupPassword = randomBytes(18).toString('hex');
  servicePasswords = new Map<ServiceName, string>(
    SERVICES.map((s) => [s, randomBytes(18).toString('hex')]),
  );
  private readonly connections: Surreal[] = [];

  private constructor(
    readonly url: string,
    readonly namespace: string,
    readonly database: string,
  ) {}

  /**
   * What reconnecting to this database later needs (its logins and stand-in Clerk keys), for a
   * database kept between runs: the local scale test's snapshot. Test credentials only.
   */
  saved(): SavedTestDatabase {
    return {
      namespace: this.namespace,
      database: this.database,
      migratorPassword: this.migratorPassword,
      backupPassword: this.backupPassword,
      servicePasswords: [...this.servicePasswords],
      publicKeyPem: this.keys.publicKeyPem,
      privateKeyPem: this.keys.privateKey
        .export({ type: 'pkcs8', format: 'pem' })
        .toString(),
    };
  }

  /** A handle on a database `saved()` described, at the test server's URL now; creates nothing. */
  static restore(saved: SavedTestDatabase): TestDatabase {
    const t = new TestDatabase(
      surrealTestLogin().url,
      saved.namespace,
      saved.database,
    );
    Object.assign(t, {
      keys: {
        publicKeyPem: saved.publicKeyPem,
        privateKey: createPrivateKey(saved.privateKeyPem),
      },
      migratorPassword: saved.migratorPassword,
      backupPassword: saved.backupPassword,
    });
    t.servicePasswords = new Map(saved.servicePasswords);
    return t;
  }

  /** A handle on an existing server and database (e.g. a dedicated container); creates nothing. */
  static at(url: string, namespace: string, database: string): TestDatabase {
    return new TestDatabase(url, namespace, database);
  }

  /**
   * migrate: false leaves an empty database with only the migrator user (no schema, no
   * services), for tests of the migration itself.
   */
  static async create({
    migrate = true,
    params,
  }: {
    migrate?: boolean;
    params?: Partial<MigrationParams>;
  } = {}): Promise<TestDatabase> {
    const t = new TestDatabase(
      surrealTestLogin().url,
      `it_${randomBytes(6).toString('hex')}`,
      'main',
    );
    const root = await t.root();
    await run(
      root,
      `DEFINE NAMESPACE ${t.namespace}; USE NS ${t.namespace};
       DEFINE DATABASE ${t.database}; USE NS ${t.namespace} DB ${t.database};
       DEFINE USER migrator ON DATABASE PASSWORD '${t.migratorPassword}' ROLES OWNER;`,
    ); // PASSWORD takes a literal only; the password is random hex
    if (migrate) {
      await t.migrate(t.params(params));
      await t.createServices();
      await t.createCommonTheme();
    }
    return t;
  }

  /** COMMON_THEME, which test stories carry: submitting needs themesMin (1) themes. */
  async createCommonTheme(): Promise<void> {
    await run(
      await this.migrator(),
      `CREATE ${COMMON_THEME} SET name = 'Common', category = themeCategory:other`,
    );
  }

  /** What OpenTofu would pass, with this database's stand-in Clerk key. */
  params(overrides: Partial<MigrationParams> = {}): MigrationParams {
    return {
      clerk_jwt_public_key: this.keys.publicKeyPem,
      identity_hash: null,
      environment: null,
      ...overrides,
    };
  }

  /** Runs the migrate Job's runner against this database as the migrator; never throws. */
  async runMigration(
    params: MigrationParams = this.params(),
    {
      bundleDir = SCHEMA_DIR,
      runner = RUNNER,
      env = {},
      onOutput,
      resume,
      bypassGrammar = false,
    }: MigrationOptions = {},
  ): Promise<MigrationRun> {
    const dir = await mkdtemp(join(tmpdir(), 'migration-params-'));
    const paramsFile = join(dir, 'params.json');
    await writeFile(paramsFile, JSON.stringify(params));
    try {
      return await new Promise<MigrationRun>((resolve) => {
        const child = execFile(
          'python3',
          [
            ...(bypassGrammar ? ['-c', BYPASS_GRAMMAR] : []),
            runner,
            bundleDir,
            '--params',
            paramsFile,
          ],
          {
            env: {
              PATH: process.env['PATH'],
              PYTHONDONTWRITEBYTECODE: '1', // no __pycache__ in libs/database/schema
              SURREAL_ENDPOINT: this.url.replace(/^ws/, 'http'),
              SURREAL_NAMESPACE: this.namespace,
              SURREAL_DATABASE: this.database,
              SURREAL_USER: 'migrator',
              SURREAL_PASS: this.migratorPassword,
              MIGRATE_WAIT_SECONDS: '20',
              MIGRATE_PENDING_WAIT_SECONDS: '20',
              ...env,
            },
          },
          (error, stdout, stderr) => {
            const output = `${stdout}${stderr}`;
            const line = stdout
              .split('\n')
              .find((l) => l.startsWith('MIGRATION SUMMARY '));
            resolve({
              exitCode: error ? Number(error.code ?? 1) : 0,
              output,
              summary: line
                ? (JSON.parse(
                    line.slice('MIGRATION SUMMARY '.length),
                  ) as MigrationSummary)
                : undefined,
            });
          },
        );
        if (onOutput) child.stdout?.on('data', (d) => onOutput(String(d)));
        // MIGRATE_TEST_PAUSE_BEFORE: the runner waits for a line on stdin.
        if (resume) void resume.then(() => child.stdin?.end('\n'));
        else child.stdin?.end();
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /**
   * The identity-check sidecar's readiness check (infra/k8s/surrealdb/base/identity_check.py),
   * with these credentials and, optionally, the expected identity config hash.
   */
  async identityCheck(
    credentials: {
      migrator: string;
      backup: string;
      services: Record<string, string>;
    },
    expected?: string,
    /** system-users.json: other system users (dev_seed in dev) and their passwords. */
    extraUsers?: Record<string, string>,
  ): Promise<{ ready: boolean; output: string }> {
    const dir = await mkdtemp(join(tmpdir(), 'identity-check-'));
    try {
      await writeFile(
        join(dir, 'credentials.json'),
        JSON.stringify(credentials),
      );
      if (expected)
        await writeFile(join(dir, 'identity-hash'), `${expected}\n`);
      if (extraUsers)
        await writeFile(
          join(dir, 'system-users.json'),
          JSON.stringify(extraUsers),
        );
      return await new Promise((resolve) => {
        execFile(
          'python3',
          [IDENTITY_CHECK],
          {
            env: {
              PATH: process.env['PATH'],
              PYTHONDONTWRITEBYTECODE: '1',
              SURREAL_ENDPOINT: this.url.replace(/^ws/, 'http'),
              SURREAL_NAMESPACE: this.namespace,
              SURREAL_DATABASE: this.database,
              IDENTITY_CREDENTIALS: join(dir, 'credentials.json'),
              IDENTITY_EXPECTED_FILE: join(dir, 'identity-hash'),
              IDENTITY_EXTRA_USERS: join(dir, 'system-users.json'),
            },
          },
          (error, stdout, stderr) =>
            resolve({ ready: !error, output: `${stdout}${stderr}` }),
        );
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** The credentials the init Secret holds for this database (as ESO renders credentials.json). */
  credentials() {
    return {
      migrator: this.migratorPassword,
      backup: this.backupPassword,
      services: Object.fromEntries(this.servicePasswords),
    };
  }

  /** Migrates (schema, Clerk access, data scripts); throws if the runner fails. */
  async migrate(
    params?: MigrationParams,
    options?: MigrationOptions,
  ): Promise<MigrationSummary> {
    const result = await this.runMigration(params, options);
    if (result.exitCode !== 0 || !result.summary) {
      throw new Error(
        `migration failed (${result.exitCode}):\n${result.output}`,
      );
    }
    return result.summary;
  }

  /**
   * One `service` record per service. In the cluster the init Job writes these (see
   * migration.int-spec.ts); here the migrator does, with the same argon2 call.
   */
  async createServices(): Promise<void> {
    const migrator = await this.migrator();
    for (const [name, secret] of this.servicePasswords) {
      await run(
        migrator,
        `UPSERT type::record('service', $name) SET secretHash = crypto::argon2::generate($secret)`,
        { name, secret },
      );
    }
  }

  private async open(auth?: AuthProvider): Promise<Surreal> {
    const db = new Surreal();
    this.connections.push(db); // closed in close(), even if connecting fails
    await db.connect(this.url, {
      namespace: this.namespace,
      database: this.database,
      authentication: auth,
      reconnect: false,
    });
    return db;
  }

  /** Unauthenticated connection with the namespace and database selected. */
  connect(): Promise<Surreal> {
    return this.open();
  }

  root(): Promise<Surreal> {
    return this.open({
      username: surrealTestLogin().user,
      password: surrealTestLogin().pass,
    });
  }

  /** A database-level system user's login (only migrator and backup exist after init). */
  systemUser(username: string, password: string): Promise<Surreal> {
    return this.open({
      namespace: this.namespace,
      database: this.database,
      username,
      password,
    });
  }

  migrator(): Promise<Surreal> {
    return this.open({
      namespace: this.namespace,
      database: this.database,
      username: 'migrator',
      password: this.migratorPassword,
    });
  }

  /** A service's own login: DEFINE ACCESS svc with its name and password. */
  service(name: ServiceName, secret?: string): Promise<Surreal> {
    // Passed to connect() (not signin()) so the SDK signs in again after a reconnect or token
    // expiry. surrealdb.js 2.0.8 types `authentication` as system users/tokens only, but its
    // runtime signs in with any credentials; 2.1.0 types record access too.
    return this.open({
      namespace: this.namespace,
      database: this.database,
      access: 'svc',
      variables: { name, secret: secret ?? this.servicePasswords.get(name) },
    } as unknown as AuthProvider);
  }

  token(clerkUserId: string, options: Partial<ClerkTokenOptions> = {}): string {
    return signRs256(
      clerkClaims(clerkUserId, {
        namespace: this.namespace,
        database: this.database,
        ...options,
      }),
      this.keys.privateKey,
    );
  }

  /**
   * A person's session: its own connection, authenticated with their Clerk token.
   *
   * Like a browser's Clerk client, it gets a fresh token (five minutes, support/jwt.ts) before the
   * last one expires: passed to connect(), the token callback is what surrealdb.js 2.0.8 renews
   * through. A token given to authenticate() instead is dropped by then (the SDK invalidates the
   * session), so a file that keeps a person's connection for longer would carry on as an anonymous session ("Anonymous access not allowed").
   */
  person(clerkUserId: string): Promise<Surreal> {
    return this.open(() => this.token(clerkUserId));
  }

  /** Closes this handle's connections only (e.g. to a server that's gone). */
  async closeConnections(): Promise<void> {
    await Promise.all(
      this.connections.map((c) => c.close().catch(() => undefined)),
    );
  }

  async close(): Promise<void> {
    await Promise.all(
      this.connections.map((c) => c.close().catch(() => undefined)),
    );
    const root = new Surreal();
    await root.connect(this.url, {
      authentication: {
        username: surrealTestLogin().user,
        password: surrealTestLogin().pass,
      },
      reconnect: false,
    });
    await root.query(`REMOVE NAMESPACE IF EXISTS ${this.namespace}`).collect();
    await root.close();
  }
}

// ---------------------------------------------------------------- fixtures

/**
 * The seven version tables: plan 4e's four legal texts (the ones people agree to, and the privacy
 * notice), the sharing principles and the Get ready page's two.
 */
export const LEGAL_TABLES = [
  'termsOfUseAgreement',
  'testimonyConsent',
  'socialMediaSharingConsent',
  'privacyNotice',
  'sharingPrinciples',
  'preparationGuidelines',
  'guidingQuestions',
] as const;
export type LegalTable = (typeof LEGAL_TABLES)[number];

/** Creates people the way production does: api-user creates the user record on first use. */
export async function createPeople(
  t: TestDatabase,
  people: Record<string, string>,
): Promise<void> {
  const apiUser = await t.service('api_user');
  for (const [id, clerkUserId] of Object.entries(people)) {
    const created = await rows(
      apiUser,
      `CREATE type::record('user', $id) SET clerkUserId = $clerkUserId`,
      { id, clerkUserId },
    );
    if (created.length !== 1) throw new Error(`could not create user:${id}`);
  }
}

/**
 * Marks people trusted submitters (submitterLimits.trusted), as the migrator: no
 * open-drafts or weekly limit. For suites about other rules that start more stories per person
 * than the limits allow.
 */
export async function trustSubmitters(
  t: TestDatabase,
  ...ids: string[]
): Promise<void> {
  const migrator = await t.migrator();
  for (const id of ids) {
    await run(
      migrator,
      `UPSERT type::record('submitterLimits', $id) SET user = type::record('user', $id),
         trusted = true`,
      { id },
    );
  }
}

/**
 * api-admin saves the next version of a legal text (plan 4e: Admins publish at /admin/consent),
 * in force at once. Answers its number.
 */
export async function publishVersion(
  t: TestDatabase,
  table: LegalTable,
  content = `Stand-in ${table} text.`,
): Promise<number> {
  // A version names the admin who published it (api-admin's publish sets it).
  const created = await rows<{ id: string }>(
    await t.service('api_admin'),
    `LET $n = (math::max(SELECT VALUE record::id(id) FROM type::table($table)) ?? -1) + 1;
     CREATE type::record($table, $n) CONTENT { content: $content, publishedBy: user:legal_admin }
       RETURN VALUE record::id(id);`,
    { table, content },
  );
  const n = created.at(-1) as unknown;
  if (typeof n !== 'number') throw new Error(`${table}: no version saved`);
  return n;
}

/**
 * The person agrees, in their own session, to the latest version of the terms of use
 * ('termsOfUse'), the testimony consent ('testimonyConsent') or the sharing principles
 * ('sharingPrinciples'), as api-user's agree command does.
 */
export function agree(
  person: SurrealQueryable,
  pointer: 'termsOfUse' | 'testimonyConsent' | 'sharingPrinciples',
  version?: number,
): Promise<Row[]> {
  const table = pointer === 'termsOfUse' ? 'termsOfUseAgreement' : pointer;
  return rows(
    person,
    `LET $v = IF $version = NONE { fn::legal::latest($table) } ELSE { type::record($table, $version) };
     UPDATE $auth SET ${pointer} = $v, ${pointer}AgreedAt = time::now();`,
    { table, version },
  );
}

/** The person agrees to the latest terms, testimony consent and sharing principles (most suites' setup). */
export async function agreeAll(person: SurrealQueryable): Promise<void> {
  for (const pointer of [
    'termsOfUse',
    'testimonyConsent',
    'sharingPrinciples',
  ] as const) {
    const r = await agree(person, pointer);
    if (r.length !== 1) throw new Error(`${pointer}: not agreed`);
  }
}

/**
 * Plan 4e: the person ticks the social media sharing box for one story of theirs, on the latest
 * version, in their own session (api-user records it with the submission).
 */
export function shareStory(
  person: SurrealQueryable,
  story: string,
): Promise<Row[]> {
  return rows(
    person,
    `UPDATE <record> $story SET
       socialMediaSharingConsent = fn::legal::latest('socialMediaSharingConsent'),
       socialMediaSharingConsentAgreedAt = time::now()`,
    { story },
  );
}

/**
 * Story text long enough to submit: a written story needs at least 200 characters from submit
 * on (Joel, 2026-10-23, from the POC). Plain filler, no testimony words.
 */
export const STORY_TEXT_PADDING =
  '. Filler for the tests, long enough to submit. '.repeat(5).trimEnd();

let storySeq = 0;
/** The person creates a draft story in their own session. */
export function createDraft(
  person: SurrealQueryable,
  fields: Row = {},
): Promise<Row[]> {
  storySeq += 1;
  return rows(
    person,
    `CREATE story CONTENT object::extend({
       submitter: $auth, slug: $slug, title: 'A story',
       primaryFormat: 'written', body: 'Text' + $padding, themeRefs: [${COMMON_THEME}]
     }, $fields)`,
    {
      slug: `story-${storySeq}-${randomBytes(3).toString('hex')}`,
      fields,
      padding: STORY_TEXT_PADDING,
    },
  );
}
