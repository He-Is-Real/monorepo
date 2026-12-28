import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Surreal } from 'surrealdb';
import type { SecretsService } from '@heisreal/secrets';
import { connectDatabase } from '../src/lib/database.module';
import {
  pinnedSurrealImage,
  removeTestContainer,
} from './support/global-setup';
import { surrealTestLogin } from './support/login';
import {
  edit,
  grantUpload,
  loadApproval,
  processed,
  step,
  submit,
} from './support/world';
import {
  agreeAll,
  createPeople,
  LEGAL_TABLES,
  type MigrationRun,
  type Outcome,
  outcome,
  rows,
  run,
  SCHEMA_DIR,
  SERVICES,
  type ServiceName,
  sha256,
  TestDatabase,
  trustSubmitters,
} from './support/harness';

/**
 * The migration Job and the cutover to one login per service, with the files they ship with: libs/database/schema through the Job's
 * runner (libs/database/schema/migrate.py), infra/k8s/surrealdb/base/init.surql.tmpl rendered the
 * way External Secrets Operator renders it (with the identity marker OpenTofu substitutes), and
 * infra/k8s/surrealdb/base/identity_check.py, the readiness check of the identity-check sidecar.
 * On the shared test server the init runs as root over /sql (what `surreal start --import-file`
 * does, without the restart); the last suite restarts a dedicated container with --import-file,
 * exactly as the StatefulSet does.
 */

const INIT_TEMPLATE = join(
  __dirname,
  '../../../infra/k8s/surrealdb/base/init.surql.tmpl',
);
/** The Job's identity check (migrate-job.yaml). */
const JOB_ENV = {
  MIGRATE_EXPECT_USERS: 'backup,migrator',
  MIGRATE_EXPECT_SERVICES: SERVICES.join(','),
};
// Every data script in libs/database/schema/data (plan 4e: 0001, 0003, 0005 and 0007 left the
// bundle; 0009 seeds version 0 of the four legal texts).
const SEEDS = [
  '0006-submission-settings',
  '0009-consent-4e',
  '0010-theme-category-other',
  '0011-story-one-text',
];
/** The four legal texts' versions, as the migrator sees them. */
const legalRows = async (db: Surreal) =>
  Object.fromEntries(
    await Promise.all(
      LEGAL_TABLES.map(async (table) => [
        table,
        await rows(db, 'SELECT * FROM type::table($table) ORDER BY id', {
          table,
        }),
      ]),
    ),
  );
const CODEX_EXAMPLES = [
  'LET $x = [RETURN 17];',
  'IF true THEN RETURN 17 END;',
  'LET $x = 1 + RETURN 17;',
];

/**
 * ESO's rendering of init.surql.tmpl ({{ .key | toJson }}) and, given a hash, OpenTofu's
 * identity marker in place of the `-- @identity-marker` line (modules/db-identity). On the shared
 * server it goes in the test's namespace. `breakApiUser` injects a runtime error into the
 * api_user hash assignment (Codex's fault probe).
 */
async function renderInit(
  t: TestDatabase,
  identityHash?: string,
  {
    breakApiUser = false,
    namespace = t.namespace,
    devSeedPassword,
  }: {
    breakApiUser?: boolean;
    namespace?: string;
    devSeedPassword?: string;
  } = {},
): Promise<string> {
  const passwords: Record<string, string> = {
    ...Object.fromEntries(t.servicePasswords),
    migrator: t.migratorPassword,
    backup: t.backupPassword,
    ...(devSeedPassword ? { dev_seed: devSeedPassword } : {}),
  };
  let text = (await readFile(INIT_TEMPLATE, 'utf8'))
    .replace(/\{\{\s*\.(\w+)\s*\|\s*toJson\s*\}\}/g, (_, key: string) => {
      if (!(key in passwords)) throw new Error(`no value for ${key}`);
      return JSON.stringify(passwords[key]);
    })
    .replace(/\bheisreal\b/g, namespace);
  // modules/db-identity's two forms of the dev-seed line, with or without dev_seed_login.
  text = text.replace(
    '-- @dev-seed-login',
    devSeedPassword
      ? `DEFINE USER OVERWRITE dev_seed ON DATABASE PASSWORD ${JSON.stringify(devSeedPassword)} ROLES EDITOR COMMENT "dev-seed: dev only (D49)";`
      : 'REMOVE USER IF EXISTS dev_seed ON DATABASE;',
  );
  if (identityHash) {
    text = text.replace(
      '-- @identity-marker',
      `UPSERT _identity:current SET hash = ${JSON.stringify(identityHash)}, appliedAt = time::now();`,
    );
  }
  if (breakApiUser) {
    text = text.replace(
      /(UPSERT service:api_user\s+SET secretHash = )crypto::argon2::generate\([^)]*\)/,
      '$1<int> "not a number"',
    );
  }
  return text;
}

/** Runs the init as root, as the server's startup import does. Returns whether it committed. */
async function initAsRoot(t: TestDatabase, sql: string): Promise<boolean> {
  return (await outcome(await t.root(), sql)).ok;
}

const bundles: string[] = [];
/** A copy of libs/database/schema with some files replaced (null = removed). */
/** The schema's last area file: tests append scratch DDL to it. */
const LAST_SCHEMA = 'schema-06-settings-and-logs.surql';
async function bundleWith(
  changes: Record<string, string | null>,
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'migration-bundle-'));
  bundles.push(dir);
  await cp(SCHEMA_DIR, dir, { recursive: true });
  for (const [path, text] of Object.entries(changes)) {
    if (text === null) await rm(join(dir, path));
    else await writeFile(join(dir, path), text);
  }
  return dir;
}
afterAll(() =>
  Promise.all(bundles.map((d) => rm(d, { recursive: true, force: true }))),
);

/** A bundle whose schema also defines a marker table, to see whether the schema step ran. */
async function withScratchTable(): Promise<string> {
  const schema = await readFile(join(SCHEMA_DIR, LAST_SCHEMA), 'utf8');
  return bundleWith({
    [LAST_SCHEMA]: `${schema}\nDEFINE TABLE OVERWRITE scratch_marker SCHEMALESS PERMISSIONS NONE;\n`,
  });
}
async function tables(t: TestDatabase): Promise<Record<string, string>> {
  const [info] = await rows<{ tables: Record<string, string> }>(
    await t.migrator(),
    'INFO FOR DB',
  );
  return info.tables;
}
const scratchTableExists = async (t: TestDatabase) =>
  'scratch_marker' in (await tables(t));
const appliedIds = async (t: TestDatabase) =>
  rows(
    await t.migrator(),
    'SELECT VALUE record::id(id) FROM _migration ORDER BY id',
  );
const pendingSteps = async (t: TestDatabase) =>
  '_migrationPending' in (await tables(t))
    ? rows(
        await t.migrator(),
        'SELECT VALUE record::id(id) FROM _migrationPending',
      )
    : [];
const categoryIds = async (t: TestDatabase, ...ids: string[]) =>
  (
    await rows<string>(
      await t.migrator(),
      `SELECT VALUE record::id(id) FROM ${ids.map((i) => `themeCategory:${i}`).join(', ')}`,
    )
  ).sort();
const category = (id: string) =>
  `CREATE themeCategory:${id} SET name = '${id}';\n`;

// ---------------------------------------------------------------- identities

describe('init + identity check + migrate on an empty database', () => {
  let t: TestDatabase;
  let first: MigrationRun;
  let oldEditor: Surreal;
  const old: Record<string, string> = {};

  beforeAll(async () => {
    t = await TestDatabase.create({ migrate: false });
    // The state before one login per service: per-service system users, as the old init Job made them.
    const root = await t.root();
    for (const [user, role] of [
      ['api_read', 'VIEWER'],
      ['api_write', 'EDITOR'],
      ['api_admin', 'EDITOR'],
      ['workflow', 'EDITOR'],
    ]) {
      old[user] = randomBytes(12).toString('hex');
      await run(
        root,
        `USE NS ${t.namespace} DB ${t.database};
         DEFINE USER ${user} ON DATABASE PASSWORD '${old[user]}' ROLES ${role};`,
      );
    }
    oldEditor = await t.systemUser('api_admin', old['api_admin']); // opened before the init
    expect(await initAsRoot(t, await renderInit(t, 'config-1'))).toBe(true);
    expect(await t.identityCheck(t.credentials(), 'config-1')).toMatchObject({
      ready: true,
    });
    first = await t.runMigration(t.params({ identity_hash: 'config-1' }), {
      env: JOB_ENV,
    });
  });
  afterAll(() => t?.close());

  it('migrates once the identity config is verified', () => {
    expect(first.exitCode).toBe(0);
    expect(first.output).toContain(
      'identities: as expected (identity config config-1 verified)',
    );
    expect(first.summary).toMatchObject({
      clerk: true,
      applied: SEEDS,
      alreadyApplied: [],
    });
  });

  it('records every data script once, with its checksum, and leaves no pending step', async () => {
    const recorded = await rows<{ id: string; checksum: string }>(
      await t.migrator(),
      'SELECT record::id(id) AS id, checksum FROM _migration ORDER BY id',
    );
    expect(recorded).toEqual(
      await Promise.all(
        SEEDS.map(async (id) => ({
          id,
          checksum: sha256(
            await readFile(join(SCHEMA_DIR, 'data', `${id}.surql`), 'utf8'),
          ),
        })),
      ),
    );
    expect(await pendingSteps(t)).toEqual([]);
  });

  it('leaves only the migrator and backup system users', async () => {
    const [info] = await rows<{ users: Record<string, string> }>(
      await t.migrator(),
      'INFO FOR DB',
    );
    expect(Object.keys(info.users).sort()).toEqual(['backup', 'migrator']);
  });

  it('pinned 3.2.4 behaviour: REMOVE USER alone leaves an open session working (hence the restart)', async () => {
    // Fails when an upgrade makes REMOVE USER end sessions; the restart-based cutover (last
    // suite) is what ends them on 3.2.4.
    expect(
      await rows(oldEditor, 'SELECT VALUE record::id(id) FROM _migration'),
    ).toEqual(SEEDS); // an EDITOR reads a PERMISSIONS NONE table
  });

  it.each(['api_read', 'api_write', 'api_admin', 'workflow'])(
    'refuses the old system-user login %s',
    async (user) => {
      await expect(t.systemUser(user, old[user])).rejects.toThrow();
    },
  );

  it.each(SERVICES)(
    '%s signs in through svc with its Secret Manager password',
    async (name) => {
      const db = await t.service(name);
      expect(await rows(db, 'RETURN $auth')).toEqual([`service:${name}`]);
      await expect(t.service(name, 'wrong-password')).rejects.toThrow();
    },
  );

  it('libs/database connects as the service through svc', async () => {
    const secrets = {
      get: async () => t.servicePasswords.get('api_public_read'),
    } as unknown as SecretsService;
    const db = await connectDatabase(
      new Surreal(),
      {
        url: t.url,
        namespace: t.namespace,
        database: t.database,
        username: 'api_public_read',
        passwordSecret: 'surreal-api-public-read-password',
      },
      secrets,
    );
    try {
      expect(await rows(db, 'RETURN $auth')).toEqual([
        'service:api_public_read',
      ]);
      // The public reads the legal texts: version 0 of each, seeded by data/0009.
      expect(await rows(db, 'SELECT VALUE id FROM privacyNotice')).toEqual([
        'privacyNotice:0',
      ]);
    } finally {
      await db.close();
    }
  });

  it('backup is a read-only system user', async () => {
    const backup = await t.systemUser('backup', t.backupPassword);
    expect(await rows(backup, 'SELECT VALUE id FROM testimonyConsent')).toEqual(
      ['testimonyConsent:0'],
    );
    await outcome(backup, category('x')); // refused or a no-op
    expect(await categoryIds(t, 'x')).toEqual([]);
    await outcome(backup, `CREATE testimonyConsent:1 CONTENT { content: 'x' }`);
    expect(
      await rows(await t.migrator(), 'SELECT VALUE id FROM testimonyConsent'),
    ).toEqual(['testimonyConsent:0']);
  });

  it('a second run is a no-op: same schema, no script re-run, data and sessions intact', async () => {
    const migrator = await t.migrator();
    const admin = await t.service('api_admin'); // a WebSocket session opened before
    await run(admin, category('kept'));
    // An admin saved version 1 of the terms (plan 4e): a later run never changes a saved version.
    await run(
      admin,
      `CREATE termsOfUseAgreement:1 CONTENT { content: 'Terms, version 1', publishedBy: user:legal_admin }`,
    );
    const before = {
      info: await rows(migrator, 'INFO FOR DB'),
      migrations: await rows(migrator, 'SELECT * FROM _migration ORDER BY id'),
      legal: await legalRows(migrator),
    };

    const again = await t.runMigration(
      t.params({ identity_hash: 'config-1' }),
      { env: JOB_ENV },
    );
    expect(again.exitCode).toBe(0);
    expect(again.summary).toMatchObject({
      applied: [],
      alreadyApplied: SEEDS,
      token: (first.summary?.token ?? 0) + 1,
    });

    expect(await rows(migrator, 'INFO FOR DB')).toEqual(before.info);
    expect(
      await rows(migrator, 'SELECT * FROM _migration ORDER BY id'),
    ).toEqual(before.migrations);
    expect(await legalRows(migrator)).toEqual(before.legal);
    expect(before.legal['termsOfUseAgreement']).toHaveLength(2);
    expect(
      await rows(admin, 'SELECT VALUE name FROM themeCategory:kept'),
    ).toEqual(['kept']);
  });

  it('re-running the init rotates a service password, and the check verifies the new one', async () => {
    const previous = t.servicePasswords.get('api_user') as string;
    t.servicePasswords.set('api_user', randomBytes(18).toString('hex'));
    expect(await initAsRoot(t, await renderInit(t, 'config-2'))).toBe(true);
    await expect(t.service('api_user', previous)).rejects.toThrow();
    expect(await rows(await t.service('api_user'), 'RETURN $auth')).toEqual([
      'service:api_user',
    ]);
    expect(await t.identityCheck(t.credentials(), 'config-2')).toMatchObject({
      ready: true,
    });
    expect(
      await rows(
        await t.migrator(),
        'SELECT VALUE hash FROM _identity:verified',
      ),
    ).toEqual(['config-2']);
  });
});

describe('P2: a failed startup init fails closed', () => {
  let t: TestDatabase;
  let oldPasswords: Map<ServiceName, string>;
  beforeAll(async () => {
    t = await TestDatabase.create({ migrate: false });
    expect(await initAsRoot(t, await renderInit(t, 'config-1'))).toBe(true);
    await t.migrate(t.params());
    expect(await t.identityCheck(t.credentials(), 'config-1')).toMatchObject({
      ready: true,
    });
    oldPasswords = new Map(t.servicePasswords);
  });
  afterAll(() => t?.close());

  it('a runtime error in a rotation keeps every old identity and no new marker, and the check stays not Ready', async () => {
    // Rotate every service password, with an error injected into api_user's new hash.
    for (const name of SERVICES) {
      t.servicePasswords.set(name, randomBytes(18).toString('hex'));
    }
    const sql = await renderInit(t, 'config-2', { breakApiUser: true });
    expect(await initAsRoot(t, sql)).toBe(false);

    const migrator = await t.migrator();
    expect(
      await rows(migrator, 'SELECT VALUE hash FROM _identity:current'),
    ).toEqual(['config-1']);
    // The whole transaction rolled back: old passwords still work, new ones don't.
    for (const name of SERVICES) {
      expect(
        await rows(
          await t.service(name, oldPasswords.get(name)),
          'RETURN $auth',
        ),
      ).toEqual([`service:${name}`]);
      await expect(t.service(name)).rejects.toThrow();
    }

    const check = await t.identityCheck(t.credentials(), 'config-2');
    expect(check.ready).toBe(false);
    expect(check.output).toContain('NOT READY');
    for (const password of [
      ...t.servicePasswords.values(),
      t.migratorPassword,
    ]) {
      expect(check.output).not.toContain(password);
    }
    expect(
      await rows(migrator, 'SELECT VALUE hash FROM _identity:verified'),
    ).toEqual(['config-1']);

    // The migrate Job waits for config-2 to be verified, and changes nothing.
    const result = await t.runMigration(
      t.params({ identity_hash: 'config-2' }),
      {
        env: { ...JOB_ENV, MIGRATE_WAIT_SECONDS: '1' },
        bundleDir: await withScratchTable(),
      },
    );
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain(
      'identity config config-2 not verified yet',
    );
    expect(await scratchTableExists(t)).toBe(false);
  });

  it('is not Ready while an old system user remains or a password is wrong', async () => {
    t.servicePasswords = new Map(oldPasswords);
    expect(await t.identityCheck(t.credentials(), 'config-1')).toMatchObject({
      ready: true,
    });
    const wrong = { ...t.credentials(), backup: 'not-the-password' };
    expect(await t.identityCheck(wrong, 'config-1')).toMatchObject({
      ready: false,
      output: expect.stringContaining("backup can't sign in"),
    });
    await run(
      await t.root(),
      `USE NS ${t.namespace} DB ${t.database};
       DEFINE USER api_admin ON DATABASE PASSWORD 'x' ROLES EDITOR;`,
    );
    expect(await t.identityCheck(t.credentials(), 'config-1')).toMatchObject({
      ready: false,
      output: expect.stringContaining(
        "system users are ['api_admin', 'backup', 'migrator']",
      ),
    });
  });
});

describe('D49: the dev-only dev_seed login', () => {
  let t: TestDatabase;
  const devSeedPassword = randomBytes(18).toString('hex');
  beforeAll(async () => {
    t = await TestDatabase.create({ migrate: false });
  });
  afterAll(() => t?.close());

  it('exists only while the init defines it, and the identity check knows it', async () => {
    expect(
      await initAsRoot(t, await renderInit(t, 'seed-1', { devSeedPassword })),
    ).toBe(true);
    const extra = { dev_seed: devSeedPassword };
    expect(
      await t.identityCheck(t.credentials(), 'seed-1', extra),
    ).toMatchObject({ ready: true });
    // Without system-users.json the extra user is unexpected: not Ready.
    expect(await t.identityCheck(t.credentials(), 'seed-1')).toMatchObject({
      ready: false,
      output: expect.stringContaining(
        "system users are ['backup', 'dev_seed', 'migrator']",
      ),
    });
    expect(
      await t.identityCheck(t.credentials(), 'seed-1', {
        dev_seed: 'not-the-password',
      }),
    ).toMatchObject({
      ready: false,
      output: expect.stringContaining("dev_seed can't sign in"),
    });
    const migrated = await t.runMigration(
      t.params({ identity_hash: 'seed-1' }),
      { env: { ...JOB_ENV, MIGRATE_EXPECT_USERS: 'backup,dev_seed,migrator' } },
    );
    expect(migrated.exitCode).toBe(0);

    // An EDITOR: it writes data but can't manage users or access.
    const seeder = await t.systemUser('dev_seed', devSeedPassword);
    expect(
      await outcome(seeder, "CREATE themeCategory:probe SET name = 'Probe'"),
    ).toMatchObject({ ok: true });
    expect(
      await outcome(
        seeder,
        "DEFINE USER intruder ON DATABASE PASSWORD 'x' ROLES OWNER",
      ),
    ).toMatchObject({ ok: false });

    // Turned off (the default everywhere but dev): the next start removes it.
    expect(await initAsRoot(t, await renderInit(t, 'seed-2'))).toBe(true);
    expect(await t.identityCheck(t.credentials(), 'seed-2')).toMatchObject({
      ready: true,
    });
  });
});

describe('the Job’s identity check', () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await TestDatabase.create({ migrate: false });
  });
  afterAll(() => t?.close());

  it('fails while an old system user remains or a service has no login', async () => {
    await run(
      await t.root(),
      `USE NS ${t.namespace} DB ${t.database};
       DEFINE USER api_admin ON DATABASE PASSWORD 'x' ROLES EDITOR;`,
    );
    const result = await t.runMigration(t.params(), {
      env: { ...JOB_ENV, MIGRATE_WAIT_SECONDS: '1' },
    });
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain(
      "system users are ['api_admin', 'migrator']",
    );
    expect(result.output).toContain('no service login yet');
    expect('story' in (await tables(t))).toBe(false); // nothing applied
  });
});

// ---------------------------------------------------------------- P1: the transaction guard

describe('P1: scripts can never commit partly', () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await TestDatabase.create();
  });
  afterAll(() => t?.close());

  // On 3.2.4 each of these ends the transaction early (tested): data scripts may not contain
  // the RETURN token at all; BEGIN/COMMIT/CANCEL nowhere; no OPTION statement.
  it.each([
    ...CODEX_EXAMPLES.map((x) => [`Codex: ${x}`, x, 'RETURN']),
    ['an indented RETURN', '    RETURN 123;', 'RETURN'],
    ['inline ; RETURN', `${category('mid').trim()} RETURN 1;`, 'RETURN'],
    ['RETURN in an IF block', 'IF true { RETURN 1 };', 'RETURN'],
    [
      'a RETURN NONE clause',
      `CREATE themeCategory:c SET name = 'c' RETURN NONE;`,
      'RETURN',
    ],
    [
      'a function with RETURN',
      'DEFINE FUNCTION OVERWRITE fn::x() { RETURN 1 };',
      'RETURN',
    ],
    ['its own transaction', 'BEGIN TRANSACTION;', 'BEGIN'],
    ['lower-case commit', 'commit;', 'COMMIT'],
    ['CANCEL', 'CANCEL TRANSACTION;', 'CANCEL'],
    ['OPTION IMPORT', 'OPTION IMPORT;', 'OPTION'],
    // Codex round 3: BREAK/CONTINUE in an IF block skip the rest of the block, and the
    // transaction (with the marker after it) still commits.
    [
      'Codex: BREAK in an IF block',
      `IF true { CREATE themeCategory:in_before SET name = 'in_before'; BREAK; CREATE themeCategory:in_after SET name = 'in_after'; };`,
      'BREAK',
    ],
    [
      'Codex: CONTINUE in an IF block',
      `IF true { CREATE themeCategory:in_before SET name = 'in_before'; CONTINUE; CREATE themeCategory:in_after SET name = 'in_after'; };`,
      'CONTINUE',
    ],
  ] as [string, string, string][])(
    'refuses %s before anything runs: no writes, no marker',
    async (_, middle, word) => {
      const result = await t.runMigration(t.params(), {
        bundleDir: await bundleWith({
          'data/0109-refused.surql': `${category('before')}${middle}\n${category('after')}`,
        }),
      });
      expect(result.exitCode).toBe(2);
      expect(result.output).toContain(word);
      expect(result.output).toContain('nothing was run');
      expect(
        await categoryIds(t, 'before', 'after', 'in_before', 'in_after'),
      ).toEqual([]);
      expect(await appliedIds(t)).toEqual(SEEDS);
      expect(await pendingSteps(t)).toEqual([]);
    },
  );

  it('allows the refused words in strings, comments and ids', async () => {
    const text = [
      `CREATE themeCategory:s SET name = 'RETURN 1; COMMIT;';`,
      '-- RETURN 1;',
      '// RETURN 1;',
      '# COMMIT;',
      '/* BEGIN; RETURN 1; */',
      `CREATE themeCategory:⟨RETURN; x⟩ SET name = "it\\"s; RETURN";`,
      'FOR $i IN [1, 2] { IF $i = 2 { CREATE themeCategory:in_loop SET name = "BREAK"; }; };',
      category('last'),
    ].join('\n');
    expect(
      await t.migrate(t.params(), {
        bundleDir: await bundleWith({ 'data/0106-allowed.surql': text }),
      }),
    ).toMatchObject({ applied: ['0106-allowed'] });
    expect(await categoryIds(t, 'last')).toEqual(['last']);
  });

  // Review round 4: SurrealDB ends `--`/`//`/`#` comments at these line separators too; the
  // scanner ended them at LF only, so a BREAK after one was hidden from it.
  it.each([
    ['U+2028 (Codex)', '\u2028'],
    ['U+0085', '\u0085'],
    ['U+2029', '\u2029'],
  ])(
    'refuses a %s line separator after a comment, before anything runs',
    async (_, sep) => {
      const text = `IF true {\n${category('sep_before')}-- comment${sep}BREAK;\n${category('sep_after')}};\n`;
      const result = await t.runMigration(t.params(), {
        bundleDir: await bundleWith({ 'data/0109-separator.surql': text }),
      });
      expect(result.exitCode).toBe(2);
      expect(result.output).toContain(
        `U+${sep.codePointAt(0)?.toString(16).toUpperCase().padStart(4, '0')}`,
      );
      expect(await categoryIds(t, 'sep_before', 'sep_after')).toEqual([]);
      expect(await appliedIds(t)).not.toContain('0109-separator');
      expect(await pendingSteps(t)).toEqual([]);
    },
  );

  it.each([
    [
      'NUL in a string',
      `CREATE themeCategory:z SET name = 'a\u0000b';\n`,
      'U+0000',
    ],
    ['a form feed', `CREATE themeCategory:z SET name = 'z';\u000c\n`, 'U+000C'],
    [
      'a vertical tab in a string',
      `CREATE themeCategory:z SET name = 'a\u000bb';\n`,
      'U+000B',
    ],
    [
      'a no-break space outside a string',
      `CREATE themeCategory:z SET name = 'z',\u00a0category = 'theme';\n`,
      'U+00A0',
    ],
    [
      'non-ASCII in a comment',
      `-- caf\u00e9\nCREATE themeCategory:z SET name = 'z';\n`,
      'printable ASCII',
    ],
  ])('refuses %s', async (_, text, message) => {
    const result = await t.runMigration(t.params(), {
      bundleDir: await bundleWith({ 'data/0109-characters.surql': text }),
    });
    expect(result.exitCode).toBe(2);
    expect(result.output).toContain(message);
    expect(await categoryIds(t, 'z')).toEqual([]);
  });

  it('allows non-ASCII text inside string literals', async () => {
    expect(
      await t.migrate(t.params(), {
        bundleDir: await bundleWith({
          'data/0108-unicode.surql': `CREATE themeCategory:uni SET name = 'caf\u00e9 ’quoted’';\n`,
        }),
      }),
    ).toMatchObject({ applied: ['0108-unicode'] });
    expect(
      await rows(
        await t.migrator(),
        'SELECT VALUE name FROM themeCategory:uni',
      ),
    ).toEqual(['caf\u00e9 ’quoted’']);
  });

  it('defence in depth: a BREAK in an IF block that got past the grammar blocks until cleared (review round 4)', async () => {
    const leaky = `IF true {\n${category('brk_before')}BREAK;\n${category('brk_after')}};\n`;
    const bundle = await bundleWith({ 'data/0110-break.surql': leaky });
    const first = await t.runMigration(t.params(), {
      bundleDir: bundle,
      bypassGrammar: true,
    });
    expect(first.exitCode).toBe(3);
    expect(first.output).toContain('PARTIAL COMMIT POSSIBLE');
    // 3.2.4 committed the transaction (marker included) but skipped brk_after.
    expect(await categoryIds(t, 'brk_before', 'brk_after')).toEqual([
      'brk_before',
    ]);
    expect(await pendingSteps(t)).toEqual(['0110-break']);

    // The second run must not treat the marker as proof: the pending row still blocks it.
    const second = await t.runMigration(t.params(), {
      bundleDir: bundle,
      bypassGrammar: true,
      env: { MIGRATE_PENDING_WAIT_SECONDS: '1' },
    });
    expect(second.exitCode).toBe(3);
    expect(second.output).toContain('blocked: unfinished step(s) 0110-break');

    // The operator completes the script's work and clears the row deliberately.
    await run(
      await t.migrator(),
      `${category('brk_after')}DELETE _migrationPending:⟨0110-break⟩;`,
    );
    expect(
      await t.migrate(t.params(), { bundleDir: bundle, bypassGrammar: true }),
    ).toMatchObject({
      applied: [],
      alreadyApplied: expect.arrayContaining(['0110-break']),
    });
  });

  // Review round 5: the regex literals /'/ made the scanner read a string where SurrealDB reads
  // code, so it missed the RETURN, and its (wrong) statement count matched the shortened reply.
  const CODEX_REGEX = `LET $open = /'/;\nUPSERT reviewProbe:before SET ran = true;\nLET $stop = [RETURN 1];\nLET $close = /'/;\nUPSERT reviewProbe:after SET ran = true;\n`;
  const probes = async () =>
    'reviewProbe' in (await tables(t))
      ? rows<string>(
          await t.migrator(),
          'SELECT VALUE record::id(id) FROM reviewProbe ORDER BY id',
        )
      : [];

  it('refuses Codex’s regex example before anything runs (grammar on)', async () => {
    const result = await t.runMigration(t.params(), {
      bundleDir: await bundleWith({ 'data/0111-regex.surql': CODEX_REGEX }),
    });
    expect(result.exitCode).toBe(2);
    expect(result.output).toContain('`/` outside a string');
    expect(await probes()).toEqual([]);
    expect(await appliedIds(t)).not.toContain('0111-regex');
  });

  it('the closing acknowledgement catches it even with the grammar off: exit 3, then blocked until cleared', async () => {
    const bundle = await bundleWith({ 'data/0111-regex.surql': CODEX_REGEX });
    const first = await t.runMigration(t.params(), {
      bundleDir: bundle,
      bypassGrammar: true,
    });
    expect(first.exitCode).toBe(3);
    expect(first.output).toContain("the step's closing nonce never came back");
    expect(await probes()).toEqual(['before']); // 3.2.4 committed the part before the RETURN
    expect(await appliedIds(t)).not.toContain('0111-regex');
    expect(await pendingSteps(t)).toEqual(['0111-regex']);

    const second = await t.runMigration(t.params(), {
      bundleDir: bundle,
      bypassGrammar: true,
      env: { MIGRATE_PENDING_WAIT_SECONDS: '1' },
    });
    expect(second.exitCode).toBe(3);
    expect(second.output).toContain('blocked: unfinished step(s) 0111-regex');

    // The operator undoes the partial write, fixes the script and clears the row.
    await run(
      await t.migrator(),
      'DELETE reviewProbe; DELETE _migrationPending:⟨0111-regex⟩;',
    );
    expect(
      await t.migrate(t.params(), {
        bundleDir: await bundleWith({
          'data/0111-regex.surql': `UPSERT reviewProbe:before SET ran = true;\nUPSERT reviewProbe:after SET ran = true;\n`,
        }),
      }),
    ).toMatchObject({ applied: ['0111-regex'] });
    expect(await probes()).toEqual(['after', 'before']);
  });

  it.each([
    ['a regex literal', "LET $r = /a'b/;", '`/` outside a string'],
    ['division', 'LET $d = 4 / 2;', '`/` outside a string'],
    [
      'an r"…" record string',
      'LET $p = r"themeCategory:a";',
      'prefixed string literal (r"',
    ],
    [
      "a u'…' uuid string",
      "LET $p = u'0189d6e3-8eac-703a-9a48-dd6c8bb0d0b6';",
      "prefixed string literal (u'",
    ],
    [
      "a d'…' datetime string",
      "LET $p = d'2024-01-01';",
      "prefixed string literal (d'",
    ],
    ['a b"…" bytes string', 'LET $p = b"ab";', 'prefixed string literal (b"'],
    ["an s'…' string", "LET $p = s'x';", "prefixed string literal (s'"],
    [
      'a backslash outside a string',
      'LET $p = 1 \\ 2;',
      '`\\` outside a string',
    ],
    ['`@`', 'LET $p = @x;', '`@` outside a string'],
    ['a closure (`|`)', 'LET $p = [1].map(|$v| $v);', '`|` outside a string'],
    ['`%`', 'LET $p = 5 % 2;', '`%` outside a string'],
  ])(
    'refuses %s in a data script, before anything runs',
    async (_, line, message) => {
      const result = await t.runMigration(t.params(), {
        bundleDir: await bundleWith({
          'data/0112-literal.surql': `${category('lit_before')}${line}\n`,
        }),
      });
      expect(result.exitCode).toBe(2);
      expect(result.output).toContain(message);
      expect(await categoryIds(t, 'lit_before')).toEqual([]);
    },
  );

  it.each([
    [
      'the old single schema.surql next to the area files',
      { 'schema.surql': 'DEFINE TABLE OVERWRITE scratch SCHEMALESS;\n' },
      'schema.surql: the schema is split into schema-NN-area.surql files',
    ],
    [
      'no schema file',
      Object.fromEntries(
        readdirSync(SCHEMA_DIR)
          .filter((f) => f.startsWith('schema-'))
          .map((f) => [f, null]),
      ),
      'no schema-NN-area.surql file',
    ],
  ] as [string, Record<string, string | null>, string][])(
    'refuses a bundle with %s, before anything runs',
    async (_, changes, message) => {
      const result = await t.runMigration(t.params(), {
        bundleDir: await bundleWith(changes),
      });
      expect(result.exitCode).toBe(2);
      expect(result.output).toContain(message);
    },
  );

  it('schema files are DDL only; RETURN only inside a DEFINE (tested contained)', async () => {
    const schema = await readFile(join(SCHEMA_DIR, LAST_SCHEMA), 'utf8');
    const dml = await t.runMigration(t.params(), {
      bundleDir: await bundleWith({
        [LAST_SCHEMA]: `${schema}\n${category('in_schema')}`,
      }),
    });
    expect(dml.exitCode).toBe(2);
    expect(dml.output).toContain('CREATE statement (only DEFINE/REMOVE here)');
    expect(await categoryIds(t, 'in_schema')).toEqual([]);

    expect(
      (
        await t.runMigration(t.params(), {
          bundleDir: await bundleWith({
            [LAST_SCHEMA]: `${schema}\nDEFINE FUNCTION OVERWRITE fn::scratch::one() { RETURN 1; };\n`,
          }),
        })
      ).exitCode,
    ).toBe(0);
  });

  it('defence in depth: a RETURN that got past the grammar fails loudly and blocks every later run', async () => {
    const leaky = `${category('dd_before')}${CODEX_EXAMPLES[0]}\n${category('dd_after')}`;
    const bypassed = await t.runMigration(t.params(), {
      bundleDir: await bundleWith({ 'data/0107-leaky.surql': leaky }),
      bypassGrammar: true,
    });
    expect(bypassed.exitCode).toBe(3);
    expect(bypassed.output).toContain(
      'PARTIAL COMMIT POSSIBLE, MANUAL RECOVERY NEEDED',
    );
    // What 3.2.4 committed before the early exit stays; the rest and the marker don't.
    expect(await categoryIds(t, 'dd_before', 'dd_after')).toEqual([
      'dd_before',
    ]);
    expect(await appliedIds(t)).not.toContain('0107-leaky');
    expect(await pendingSteps(t)).toEqual(['0107-leaky']);

    // A retry, even with the script fixed, refuses to start: it can't mark 0107 as done.
    const retry = await t.runMigration(t.params(), {
      bundleDir: await bundleWith({
        'data/0107-leaky.surql': `${category('dd_before')}${category('dd_after')}`,
      }),
      env: { MIGRATE_PENDING_WAIT_SECONDS: '1' },
    });
    expect(retry.exitCode).toBe(3);
    expect(retry.output).toContain('blocked: unfinished step(s) 0107-leaky');
    expect(await appliedIds(t)).not.toContain('0107-leaky');

    // The operator checks the data, undoes the partial write, clears the row (README).
    await run(
      await t.migrator(),
      'DELETE themeCategory:dd_before; DELETE _migrationPending:⟨0107-leaky⟩;',
    );
    expect(
      await t.migrate(t.params(), {
        bundleDir: await bundleWith({
          'data/0107-leaky.surql': `${category('dd_before')}${category('dd_after')}`,
        }),
      }),
    ).toMatchObject({ applied: ['0107-leaky'] });
    expect(await categoryIds(t, 'dd_before', 'dd_after')).toEqual([
      'dd_after',
      'dd_before',
    ]);
  });
});

// ---------------------------------------------------------------- the allow-list, proved on 3.2.4

/**
 * Round 3: the data-script grammar is an allow-list (migrate.py ALLOWED_STATEMENTS and
 * REFUSED_WORDS). Every allowed statement form runs to completion in each context (top level,
 * IF block, FOR block), with the statements after it and the _migration marker reached; every
 * refused word is refused before anything runs; and for the control-flow words, running the same
 * script directly (no runner) shows why: statements are skipped, and for BREAK/CONTINUE the
 * marker after the block still commits.
 */
describe('allow-list: the guard matches 3.2.4', () => {
  let t: TestDatabase;
  let seq = 100;
  beforeAll(async () => {
    t = await TestDatabase.create();
  });
  afterAll(() => t?.close());

  const contexts: Record<string, (body: string) => string> = {
    top: (body) => body,
    'IF block': (body) => `IF true {\n${body}\n};`,
    'FOR block': (body) => `FOR $i IN [1] {\n${body}\n};`,
  };
  const wrap = (ctx: string, k: string, stmt: string) =>
    contexts[ctx](
      `CREATE themeCategory:in_before_${k} SET name = 'b';\n${stmt};\nCREATE themeCategory:in_after_${k} SET name = 'a';`,
    );
  const exists = async (id: string) =>
    (await rows(await t.migrator(), `SELECT VALUE id FROM themeCategory:${id}`))
      .length === 1;

  // stmt(k) and what must hold afterwards (besides in_after and the marker).
  const allowed: Record<
    string,
    [(k: string) => string, (k: string) => Promise<boolean>]
  > = {
    CREATE: [
      (k) => `CREATE themeCategory:e_${k} SET name = 'e'`,
      (k) => exists(`e_${k}`),
    ],
    UPDATE: [
      (k) => `UPDATE themeCategory:in_before_${k} SET name = 'updated'`,
      async (k) =>
        (
          await rows<string>(
            await t.migrator(),
            `SELECT VALUE name FROM themeCategory:in_before_${k}`,
          )
        )[0] === 'updated',
    ],
    UPSERT: [
      (k) => `UPSERT themeCategory:e_${k} SET name = 'e'`,
      (k) => exists(`e_${k}`),
    ],
    DELETE: [
      (k) => `DELETE themeCategory:in_before_${k}`,
      async (k) => !(await exists(`in_before_${k}`)),
    ],
    LET: [() => 'LET $v = 1', async () => true],
    IF: [
      (k) => `IF true { CREATE themeCategory:e_${k} SET name = 'e'; }`,
      (k) => exists(`e_${k}`),
    ],
    FOR: [
      (k) => `FOR $x IN [1, 2] { UPSERT themeCategory:e_${k} SET name = 'e'; }`,
      (k) => exists(`e_${k}`),
    ],
    SELECT: [() => 'SELECT * FROM themeCategory', async () => true],
  };
  const allowedCases = Object.keys(allowed).flatMap((form) =>
    Object.keys(contexts).map((ctx) => [form, ctx]),
  );

  it.each(allowedCases)(
    'allowed: %s in %s runs to completion, marker last',
    async (form, ctx) => {
      const k = `${form}_${ctx}`.toLowerCase().replace(/\W+/g, '_');
      const script = `${String(++seq).padStart(4, '0')}-allowed`;
      const [stmt, holds] = allowed[form];
      const run_ = await t.runMigration(t.params(), {
        bundleDir: await bundleWith({
          [`data/${script}.surql`]: `${wrap(ctx, k, stmt(k))}\n`,
        }),
      });
      expect(run_.exitCode).toBe(0);
      expect(await exists(`in_after_${k}`)).toBe(true);
      expect(await holds(k)).toBe(true);
      expect(await appliedIds(t)).toContain(script);
    },
  );

  it.each(Object.keys(contexts))(
    'allowed: THROW in %s aborts the step, confirmed by the server',
    async (ctx) => {
      const k = `throw_${ctx}`.replace(/\W+/g, '_');
      const script = `${String(++seq).padStart(4, '0')}-throws`;
      const result = await t.runMigration(t.params(), {
        bundleDir: await bundleWith({
          [`data/${script}.surql`]: `${wrap(ctx, k, "THROW 'stop'")}\n`,
        }),
      });
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("the server refused the step's COMMIT");
      expect(await exists(`in_before_${k}`)).toBe(false);
      expect(await appliedIds(t)).not.toContain(script);
      expect(await pendingSteps(t)).toEqual([]);
    },
  );

  const refused: Record<string, string> = {
    RETURN: 'RETURN 1',
    BREAK: 'BREAK',
    CONTINUE: 'CONTINUE',
    BEGIN: 'BEGIN TRANSACTION',
    COMMIT: 'COMMIT TRANSACTION',
    CANCEL: 'CANCEL TRANSACTION',
    OPTION: 'OPTION IMPORT',
    SLEEP: 'SLEEP 1ms',
    USE: 'USE NS elsewhere',
    DEFINE: 'DEFINE TABLE scratch_def SCHEMALESS',
    REMOVE: 'REMOVE TABLE IF EXISTS scratch_def',
    ALTER: "ALTER TABLE themeCategory COMMENT 'x'",
    INFO: 'INFO FOR DB',
    KILL: "KILL u'0189d6e3-8eac-703a-9a48-dd6c8bb0d0b6'",
    LIVE: 'LIVE SELECT * FROM themeCategory',
    THEN: "IF true THEN CREATE themeCategory:t SET name = 't' END",
    INSERT: "INSERT INTO themeCategory { id: themeCategory:ins, name: 'i' }",
    RELATE: 'RELATE themeCategory:a->rel->themeCategory:b',
  };
  const refusedCases = Object.keys(refused).flatMap((word) =>
    Object.keys(contexts).map((ctx) => [word, ctx]),
  );

  it.each(refusedCases)(
    'refused: %s in %s, before anything runs',
    async (word, ctx) => {
      const k = `ref_${word}_${ctx}`.toLowerCase().replace(/\W+/g, '_');
      const script = `${String(++seq).padStart(4, '0')}-refused`;
      const result = await t.runMigration(t.params(), {
        bundleDir: await bundleWith({
          [`data/${script}.surql`]: `${wrap(ctx, k, refused[word])}\n`,
        }),
      });
      expect(result.exitCode).toBe(2);
      expect(result.output).toContain(word);
      expect(await exists(`in_before_${k}`)).toBe(false);
      expect(await appliedIds(t)).not.toContain(script);
    },
  );

  // Why: the same script run directly in a transaction with a marker after it, as the runner
  // would without the grammar.
  it.each([
    ['RETURN', 'top', 'skips the rest and the marker'],
    ['RETURN', 'IF block', 'skips the rest and the marker'],
    ['RETURN', 'FOR block', 'skips the rest and the marker'],
    [
      'BREAK',
      'IF block',
      'skips the rest of the block, but the marker commits',
    ],
    [
      'BREAK',
      'FOR block',
      'skips the rest of the block, but the marker commits',
    ],
    [
      'CONTINUE',
      'IF block',
      'skips the rest of the block, but the marker commits',
    ],
    [
      'CONTINUE',
      'FOR block',
      'skips the rest of the block, but the marker commits',
    ],
  ])('reality on 3.2.4: %s in %s %s', async (word, ctx, what) => {
    const k = `real_${word}_${ctx}`.toLowerCase().replace(/\W+/g, '_');
    await outcome(
      await t.migrator(),
      `BEGIN TRANSACTION;\n${wrap(ctx, k, refused[word])}\nCREATE themeCategory:mark_${k} SET name = 'm';\nCOMMIT TRANSACTION;`,
    );
    expect(await exists(`in_before_${k}`)).toBe(true); // committed
    expect(await exists(`in_after_${k}`)).toBe(false); // silently skipped
    expect(await exists(`mark_${k}`)).toBe(what.includes('marker commits'));
  });
});

// ---------------------------------------------------------------- data scripts

/**
 * The release before database review 2: main at the start of that branch, with the schema in one
 * file (schema.surql), the audit log, the three fence tables, user.gdprDeletedAt and data/0004 and
 * 0008. Every existing database (dev) was migrated with it. A main commit, so it stays reachable.
 */
const PREVIOUS_RELEASE = '049f5de4d29b034343de50130f1a8bbbe5e752dc';

/** A release's bundle and runner, straight from git. */
async function releasedBundle(commit: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'previous-release-'));
  bundles.push(dir);
  const archive = execFileSync(
    'git',
    ['archive', '--format=tar', commit, 'libs/database/schema'],
    { cwd: join(__dirname, '../../..'), maxBuffer: 64 * 1024 * 1024 },
  );
  execFileSync('tar', ['-x', '-C', dir], { input: archive });
  return join(dir, 'libs/database/schema');
}

describe('upgrading a database migrated by the previous release (database review 2)', () => {
  let t: TestDatabase;
  let previous: string;
  let refused: MigrationRun;
  let upgrade: MigrationRun;
  let before: string[];
  let afterRefused: string[];
  const OLD_TABLES = [
    'auditLog',
    'personFence',
    'identityFence',
    'themeFence',
    'tag',
  ];
  beforeAll(async () => {
    // The old single-file layout.
    previous = await releasedBundle(PREVIOUS_RELEASE);
    t = await TestDatabase.create({ migrate: false });
    await t.migrate(t.params({ environment: 'dev' }), {
      bundleDir: previous,
      runner: join(previous, 'migrate.py'),
    });
    await t.createServices();
    await t.createCommonTheme();
    await createPeople(t, { ann: 'user_ann' });
    const migrator = await t.migrator();
    await run(
      migrator,
      `CREATE auditLog:old CONTENT { service: 'api-admin', action: 'SaveThemes',
         entity: themeCatalog:current }`,
    );
    before = Object.keys(await tables(t));
    refused = await t.runMigration(t.params({ environment: 'dev' }));
    afterRefused = Object.keys(await tables(t));
    upgrade = await t.runMigration(
      t.params({ environment: 'dev', dev_database_reset: 'db-review-2-b1' }),
    );
  }, 3 * 60_000);
  afterAll(() => t?.close());

  it('started from the old tables', () => {
    expect(before).toEqual(expect.arrayContaining(OLD_TABLES));
  });

  it('without the dev reset, refuses before changing anything: the draft legal texts changed', () => {
    expect(refused.exitCode).toBe(1);
    expect(refused.output).toContain(
      '0009-consent-4e.surql changed after it was applied',
    );
    // Only the runner's own bookkeeping table is new (its lease defines it).
    expect(afterRefused.filter((name) => name !== '_migrationReset')).toEqual(
      before,
    );
  });

  it('with it, wipes the database and rebuilds it from this release', async () => {
    expect(upgrade.exitCode).toBe(0);
    expect(upgrade.summary).toMatchObject({
      reset: 'db-review-2-b1',
      applied: SEEDS,
      alreadyApplied: [],
    });
    const now = Object.keys(await tables(t));
    for (const table of OLD_TABLES) expect(now).not.toContain(table);
    const migrator = await t.migrator();
    for (const table of LEGAL_TABLES) {
      expect(
        await rows(migrator, 'SELECT VALUE id FROM type::table($table)', {
          table,
        }),
      ).toEqual([`${table}:0`]);
    }
    expect(await rows(migrator, 'SELECT VALUE id FROM user')).toEqual([]);
    expect(await rows(migrator, 'SELECT * FROM _setting')).toEqual([
      { id: '_setting:current', environment: 'dev' },
    ]);
    // The service logins stay: their password hashes come from SurrealDB's startup init.
    expect(
      await rows(await t.service('api_user'), 'RETURN $auth.id'),
    ).toBeDefined();
  });

  it('a second run changes nothing', async () => {
    await createPeople(t, { bea: 'user_bea' });
    expect(
      await t.migrate(
        t.params({ environment: 'dev', dev_database_reset: 'db-review-2-b1' }),
      ),
    ).toMatchObject({ reset: null, applied: [], alreadyApplied: SEEDS });
    expect(
      await rows(await t.migrator(), 'SELECT VALUE record::id(id) FROM user'),
    ).toEqual(['bea']);
  });
});

/** The last release whose stories had a description beside their body. A main commit. */
const TWO_TEXTS_RELEASE = '4f66c6b84b2bfa14bfbe640f0823ed45d624c094';

describe('data/0011 gives the stories that had a description one text (BWF1)', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  const BODY = `The story as written. ${'More of it. '.repeat(25)}`.trim();
  const texts = async () =>
    Object.fromEntries(
      (
        await rows<{ id: string; body?: string }>(
          migrator,
          'SELECT record::id(id) AS id, body FROM story',
        )
      ).map(({ id, body }) => [id, body ?? null]),
    );
  const searched = async (id: string) =>
    (
      await rows<string>(
        migrator,
        `SELECT VALUE searchText FROM type::record('storySearch', $id)`,
        { id },
      )
    )[0];
  let touchedBefore: unknown;
  const touched = () =>
    rows(
      migrator,
      'SELECT id, updatedAt, currentStatus FROM story ORDER BY id',
    );

  beforeAll(async () => {
    const old = await releasedBundle(TWO_TEXTS_RELEASE);
    t = await TestDatabase.create({ migrate: false });
    await t.migrate(t.params(), {
      bundleDir: old,
      runner: join(old, 'migrate.py'),
    });
    await t.createServices();
    await t.createCommonTheme();
    migrator = await t.migrator();
    await createPeople(t, { pat: 'user_pat', moderator: 'user_mod' });
    await trustSubmitters(t, 'pat');
    const pat = await t.person('user_pat');
    await agreeAll(pat);
    const create = (
      id: string,
      format: 'video' | 'written',
      description: string,
      body?: string,
    ) =>
      rows(
        pat,
        `CREATE type::record('story', $id) CONTENT { submitter: $auth, slug: $id,
           title: 'Story ' + $id, description: $description, body: $body,
           primaryFormat: $format, themeRefs: [theme:common] }`,
        { id, format, description, body },
      );
    const publish = async (id: string) => {
      await submit(pat, id);
      await loadApproval(migrator, id);
    };
    await create('written_both', 'written', 'A quote above it', BODY);
    await publish('written_both');
    for (const id of ['video_live', 'video_again']) {
      await create(id, 'video', 'How rivers led me home');
      const granted = await grantUpload(await t.service('api_user'), {
        video: `file_${id}`,
        story: id,
        person: 'pat',
        version: 1,
      });
      if (!granted.ok) throw new Error(granted.error);
      await submit(pat, id);
      await processed(await t.service('workflow'), id, { transcribed: false });
      await loadApproval(migrator, id);
    }
    await edit(pat, 'video_again');
    await create('video_blank_body', 'video', 'Only a description', ' \n ');
    await create('video_both', 'video', 'Loses', 'Wins');
    await create('video_neither', 'video', '');
    await create('video_spaces', 'video', '  ');
    touchedBefore = await touched();
    expect(await t.migrate(t.params())).toMatchObject({
      applied: ['0011-story-one-text'],
    });
  }, 3 * 60_000);
  afterAll(() => t?.close());

  it('moves a description into an empty body, and a body that has words wins', async () => {
    expect(await texts()).toEqual({
      written_both: BODY,
      video_live: 'How rivers led me home',
      video_again: 'How rivers led me home',
      video_blank_body: 'Only a description',
      video_both: 'Wins',
      video_neither: null,
      video_spaces: null,
    });
  });

  it('leaves no description stored, on any story', async () => {
    expect(
      await rows(
        migrator,
        'SELECT VALUE id FROM story WHERE description != NONE',
      ),
    ).toEqual([]);
  });

  it('builds the search words of published stories again, from the one text (REQ-BRW-033)', async () => {
    expect(await searched('written_both')).toBe(
      `Story written_both ${BODY} Common`,
    );
    expect(await searched('video_live')).toBe(
      'Story video_live How rivers led me home Common',
    );
    expect(await searched('video_both')).toBeUndefined();
  });

  it('counts as nobody’s edit: same dates, same status, no "words changed" (REQ-MOD-011)', async () => {
    expect(await touched()).toEqual(touchedBefore);
    expect(
      await rows(
        migrator,
        `SELECT VALUE id FROM storyStatusLog WHERE action = 'wordsChanged'`,
      ),
    ).toEqual([]);
  });

  it('the person can go on editing a story that had a description', async () => {
    const pat = await t.person('user_pat');
    await run(pat, `UPDATE story:video_again SET body = 'New words'`);
    expect((await texts())['video_again']).toBe('New words');
  });
});

describe('dev database reset', () => {
  const RESET = { environment: 'dev', dev_database_reset: 'r1' };
  /** A migrated dev database with a person, a category, a stray table and a stray function. */
  async function devDatabase(environment: string | null = 'dev') {
    const t = await TestDatabase.create({ migrate: false });
    await t.migrate(t.params({ environment }));
    await t.createServices();
    await createPeople(t, { ann: 'user_ann' });
    await run(
      await t.migrator(),
      `${category('kept_until_reset')}
       DEFINE TABLE OVERWRITE stray SCHEMALESS PERMISSIONS NONE;
       DEFINE FUNCTION OVERWRITE fn::stray::one() { RETURN 1; };`,
    );
    return t;
  }
  const leftovers = async (t: TestDatabase) => {
    const [info] = await rows<{
      tables: Record<string, string>;
      functions: Record<string, string>;
    }>(await t.migrator(), 'INFO FOR DB');
    return {
      stray: 'stray' in info.tables,
      strayFunction: 'stray::one' in info.functions,
      people: await rows(
        await t.migrator(),
        'SELECT VALUE record::id(id) FROM user',
      ),
      categories: await categoryIds(t, 'kept_until_reset'),
    };
  };

  it.each(['prod', null])(
    'with the environment parameter %s, refuses before changing anything',
    async (environment: string | null) => {
      const t = await devDatabase();
      try {
        const result = await t.runMigration(
          t.params({ ...RESET, environment }),
        );
        expect(result.exitCode).toBe(1);
        expect(result.output).toContain(
          "dev_database_reset is set but the environment isn't dev",
        );
        expect(await leftovers(t)).toEqual({
          stray: true,
          strayFunction: true,
          people: ['ann'],
          categories: ['kept_until_reset'],
        });
      } finally {
        await t.close();
      }
    },
  );

  it('refuses, before changing anything, a database that doesn’t say it is dev', async () => {
    const t = await devDatabase('prod');
    try {
      const result = await t.runMigration(t.params(RESET));
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain(
        "this database doesn't say it is dev (_setting:current.environment is 'prod')",
      );
      expect((await leftovers(t)).people).toEqual(['ann']);
      expect(await pendingSteps(t)).toEqual([]);
    } finally {
      await t.close();
    }
  });

  it('refuses a name that isn’t a short lowercase name', async () => {
    const t = await devDatabase();
    try {
      const result = await t.runMigration(
        t.params({ ...RESET, dev_database_reset: 'r1; REMOVE TABLE user' }),
      );
      expect(result.exitCode).toBe(1);
      expect((await leftovers(t)).people).toEqual(['ann']);
    } finally {
      await t.close();
    }
  });

  it('wipes a dev database once per name, keeping the service logins, and rebuilds it', async () => {
    const t = await devDatabase();
    try {
      const first = await t.migrate(t.params(RESET));
      expect(first).toMatchObject({ reset: 'r1', applied: SEEDS });
      expect(await leftovers(t)).toEqual({
        stray: false,
        strayFunction: false,
        people: [],
        categories: [],
      });
      // Rebuilt: the schema works, the seeds are in, and the services still sign in.
      await createPeople(t, { bea: 'user_bea' });
      await run(await t.service('api_admin'), category('kept_until_reset'));
      expect(await categoryIds(t, 'kept_until_reset')).toEqual([
        'kept_until_reset',
      ]);

      // The same name again: nothing is wiped.
      expect(await t.migrate(t.params(RESET))).toMatchObject({
        reset: null,
        applied: [],
        alreadyApplied: SEEDS,
      });
      expect((await leftovers(t)).people).toEqual(['bea']);

      // A new name wipes again.
      expect(
        await t.migrate(t.params({ ...RESET, dev_database_reset: 'r2' })),
      ).toMatchObject({ reset: 'r2', applied: SEEDS });
      expect((await leftovers(t)).people).toEqual([]);
      expect(
        await rows(
          await t.migrator(),
          'SELECT VALUE record::id(id) FROM _migrationReset ORDER BY id',
        ),
      ).toEqual(['r1', 'r2']);
    } finally {
      await t.close();
    }
  });

  it('on a new database, only records the name, so a later run doesn’t wipe what was built', async () => {
    const t = await TestDatabase.create({ migrate: false });
    try {
      expect(await t.migrate(t.params(RESET))).toMatchObject({
        reset: 'r1',
        applied: SEEDS,
      });
      await t.createServices();
      await createPeople(t, { ann: 'user_ann' });
      expect(await t.migrate(t.params(RESET))).toMatchObject({ reset: null });
      expect(
        await rows(await t.migrator(), 'SELECT VALUE record::id(id) FROM user'),
      ).toEqual(['ann']);
    } finally {
      await t.close();
    }
  });
});

/**
 * data/0009 seeds version 0 of each text only where none exists: a version already saved stays
 * as it was (a database whose admin saved one before the script ran, say).
 */
describe('data/0009 on a database that already has a version 0', () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await TestDatabase.create({ migrate: false });
    const without = await bundleWith({ 'data/0009-consent-4e.surql': null });
    await t.migrate(t.params(), { bundleDir: without });
    await t.createServices();
  });
  afterAll(() => t?.close());

  it('keeps the saved version and seeds only the missing ones', async () => {
    await run(
      await t.service('api_admin'),
      `CREATE privacyNotice:0 CONTENT { content: 'Our own first notice', publishedBy: user:legal_admin }`,
    );
    const migrator = await t.migrator();
    const [saved] = await rows(migrator, 'SELECT * FROM privacyNotice:0');
    expect(await t.migrate(t.params())).toMatchObject({
      applied: ['0009-consent-4e'],
    });
    expect(await rows(migrator, 'SELECT * FROM privacyNotice')).toEqual([
      saved,
    ]);
    for (const table of LEGAL_TABLES) {
      expect(
        await rows(migrator, 'SELECT VALUE id FROM type::table($table)', {
          table,
        }),
      ).toEqual([`${table}:0`]);
    }
  });
});

/**
 * C1 "fill in" (Joel, 2026-11-01): data/0009 records everyone who exists when it runs as agreeing
 * to version 0 of the terms of use and the testimony consent, at the database's time, so stories
 * already waiting can be approved. Erased stubs stay without agreements; people who arrive later
 * agree themselves.
 */
describe('data/0009 fills in the agreements of the people who exist when it runs', () => {
  let t: TestDatabase;
  let admin: Surreal;
  let migrator: Surreal;
  let ranFrom: string;
  let ranTo: string;
  let refusedBefore: Outcome;
  const now = async () =>
    (await rows<string>(migrator, 'RETURN <string> time::now()'))[0] as string;
  beforeAll(async () => {
    t = await TestDatabase.create({ migrate: false });
    const without = await bundleWith({ 'data/0009-consent-4e.surql': null });
    await t.migrate(t.params(), { bundleDir: without });
    await t.createServices();
    await t.createCommonTheme();
    admin = await t.service('api_admin');
    migrator = await t.migrator();
    await createPeople(t, { ann: 'user_ann' });
    await run(
      migrator,
      `CREATE user:gone CONTENT { status: 'deleted' };
       CREATE story:waiting CONTENT { submitter: user:ann, slug: 'waiting', title: 'T', primaryFormat: 'written', body: $body,
         themeRefs: [theme:common] };
       CREATE storyStatusLog CONTENT { story: story:waiting, action: 'sent', actor: 'person' };`,
      { body: 'x'.repeat(250) },
    );
    refusedBefore = await outcome(
      admin,
      `CREATE storyStatusLog CONTENT { story: story:waiting, action: 'approved', by: user:moderator, staffEmail: 'moderator@heisreal.today' }`,
    );
    ranFrom = await now();
    expect(await t.migrate(t.params())).toMatchObject({
      applied: ['0009-consent-4e'],
    });
    ranTo = await now();
  });
  afterAll(() => t?.close());

  it('a waiting story couldn’t be approved before it ran', () => {
    expect(!refusedBefore.ok && refusedBefore.error).toContain(
      'testimony_consent_required',
    );
  });

  it('everyone who existed agreed to version 0 of both, at the time it ran; erased stubs did not', async () => {
    const people = await rows<Record<string, string | undefined>>(
      migrator,
      `SELECT record::id(id) AS id, termsOfUse, termsOfUseAgreedAt AS termsAt,
         testimonyConsent, testimonyConsentAgreedAt AS testimonyAt
         FROM user ORDER BY id`,
    );
    expect(people).toEqual([
      expect.objectContaining({
        id: 'ann',
        termsOfUse: 'termsOfUseAgreement:0',
        testimonyConsent: 'testimonyConsent:0',
      }),
      { id: 'gone' },
    ]);
    for (const person of people.filter((p) => p.id !== 'gone')) {
      for (const at of [person.termsAt, person.testimonyAt]) {
        expect(Date.parse(at ?? '')).toBeGreaterThanOrEqual(
          Date.parse(ranFrom),
        );
        expect(Date.parse(at ?? '')).toBeLessThanOrEqual(Date.parse(ranTo));
      }
    }
  });

  it('the waiting story can now be approved and published', async () => {
    await step(admin, 'waiting', 'approved');
    expect(
      await rows(
        await t.service('api_public_read'),
        'SELECT VALUE id FROM story:waiting',
      ),
    ).toEqual(['story:waiting']);
  });

  it('someone who arrives afterwards has agreed to nothing until they do so themselves', async () => {
    await createPeople(t, { bob: 'user_bob' });
    expect(
      await rows(
        migrator,
        'SELECT termsOfUse, testimonyConsent FROM ONLY user:bob',
      ),
    ).toEqual([{}]);
  });
});

describe('data scripts on an already-migrated database', () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await TestDatabase.create();
  });
  afterAll(() => t?.close());

  it('runs a new script exactly once', async () => {
    const bundle = await bundleWith({
      'data/0113-add-category.surql': category('migrated'),
    });
    expect(await t.migrate(t.params(), { bundleDir: bundle })).toMatchObject({
      applied: ['0113-add-category'],
      alreadyApplied: SEEDS,
    });
    // CREATE fails on an existing record, so a re-run would fail this migration.
    expect(await t.migrate(t.params(), { bundleDir: bundle })).toMatchObject({
      applied: [],
      alreadyApplied: [...SEEDS, '0113-add-category'],
    });
    expect(await categoryIds(t, 'migrated')).toEqual(['migrated']);
  });

  it('a failing script leaves no _migration row, none of its writes and no pending row, and stops there', async () => {
    const failing = await bundleWith({
      'data/0114-fails.surql': `${category('partial')}THROW 'boom';\n`,
      'data/0115-after.surql': category('after'),
    });
    const result = await t.runMigration(t.params(), { bundleDir: failing });
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('0114-fails: An error occurred: boom');
    expect(result.output).toContain("the server refused the step's COMMIT");
    expect(await appliedIds(t)).toEqual([...SEEDS, '0113-add-category']);
    expect(await categoryIds(t, 'partial', 'after')).toEqual([]);
    expect(await pendingSteps(t)).toEqual([]);

    const fixed = await bundleWith({
      'data/0114-fails.surql': category('partial'),
      'data/0115-after.surql': category('after'),
    });
    expect(await t.migrate(t.params(), { bundleDir: fixed })).toMatchObject({
      applied: ['0114-fails', '0115-after'],
    });
  });

  it('refuses to go on if an applied script has changed', async () => {
    const original = await readFile(
      join(SCHEMA_DIR, 'data/0009-consent-4e.surql'),
      'utf8',
    );
    const result = await t.runMigration(t.params(), {
      bundleDir: await bundleWith({
        'data/0009-consent-4e.surql': `${original}-- edited\n`,
      }),
    });
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain(
      '0009-consent-4e.surql changed after it was applied',
    );
  });

  it('a failing schema leaves the previous schema in place', async () => {
    const schema = await readFile(join(SCHEMA_DIR, LAST_SCHEMA), 'utf8');
    const broken = await bundleWith({
      // DDL only, failing at run time (no IF EXISTS).
      [LAST_SCHEMA]: `${schema}\nDEFINE TABLE OVERWRITE scratch SCHEMALESS;\nDEFINE FIELD OVERWRITE note ON story TYPE string;\nREMOVE TABLE does_not_exist;\n`,
    });
    const result = await t.runMigration(t.params(), { bundleDir: broken });
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('schema:');
    expect('scratch' in (await tables(t))).toBe(false);
    const [story] = await rows<{ fields: Record<string, string> }>(
      await t.migrator(),
      'INFO FOR TABLE story',
    );
    expect(story.fields['note']).toBeUndefined();
    expect(await pendingSteps(t)).toEqual([]);
  });
});

// ---------------------------------------------------------------- parameters, DPA texts

describe('parameters (OpenTofu values)', () => {
  it('refuses, before changing anything, a script that uses a parameter passed as null', async () => {
    const t = await TestDatabase.create();
    try {
      const result = await t.runMigration(
        t.params({ clerk_jwt_public_key: null }),
        {
          bundleDir: await bundleWith({
            [LAST_SCHEMA]: `${await readFile(join(SCHEMA_DIR, LAST_SCHEMA), 'utf8')}\nDEFINE TABLE OVERWRITE scratch_marker SCHEMALESS PERMISSIONS NONE;\n`,
            'data/0113-needs-key.surql': `CREATE themeCategory:k SET name = $clerk_jwt_public_key;\n`,
          }),
        },
      );
      expect(result.exitCode).toBe(1);
      // migrate.py's wording; it's part of the migration bundle, so it keeps the old tool name.
      expect(result.output).toContain(
        '0113-needs-key.surql uses clerk_jwt_public_key, which Terraform passed as null',
      );
      expect(await scratchTableExists(t)).toBe(false);
    } finally {
      await t.close();
    }
  });
});

// ---------------------------------------------------------------- fencing token

describe('P2: overlapping runners (fencing token from the database)', () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await TestDatabase.create();
  });
  afterAll(() => t?.close());

  const lockToken = async () =>
    (
      await rows<number>(
        await t.migrator(),
        'SELECT VALUE token FROM _migrationRun:lock',
      )
    )[0];

  it('two identical runners at once: distinct tokens, the script applied exactly once, nothing left pending', async () => {
    const bundle = await bundleWith({
      'data/0013-once.surql': category('once'),
    });
    const before = await lockToken();
    const [a, b] = await Promise.all([
      t.runMigration(t.params(), { bundleDir: bundle }),
      t.runMigration(t.params(), { bundleDir: bundle }),
    ]);
    expect([a.exitCode, b.exitCode].every((c) => c === 0 || c === 1)).toBe(
      true,
    );
    expect([a.exitCode, b.exitCode]).toContain(0);
    expect(await lockToken()).toBe(before + 2);
    expect(await appliedIds(t)).toEqual([...SEEDS, '0013-once']);
    expect(await categoryIds(t, 'once')).toEqual(['once']);
    expect(await pendingSteps(t)).toEqual([]);
  });

  it('a run paused mid-step loses to a run that started after it, keeping nothing of that step', async () => {
    const withStep = await bundleWith({
      'data/0110-paused.surql': category('paused'),
    });
    // A writes 0110's pending row, then holds (an explicit pause, no timing): B starts, takes
    // the lock and waits for A's pending row; then A sends 0110's transaction.
    let inStep: () => void = () => undefined;
    const aInStep = new Promise<void>((r) => (inStep = r));
    let release: () => void = () => undefined;
    const resume = new Promise<void>((r) => (release = r));
    const a = t.runMigration(t.params(), {
      bundleDir: withStep,
      env: { MIGRATE_TEST_PAUSE_BEFORE: '0110-paused' },
      onOutput: (chunk) => {
        if (chunk.includes('0110-paused: paused before its transaction'))
          inStep();
      },
      resume,
    });
    await aInStep;
    const b = t.runMigration(t.params(), {
      // The newer bundle, without 0110.
      onOutput: (chunk) => {
        if (chunk.includes('waiting for an overtaken run to clean up'))
          release();
      },
    });
    const [resultA, resultB] = await Promise.all([a, b]);
    expect(resultB.exitCode).toBe(0);
    expect(resultA.exitCode).toBe(1);
    expect(resultA.output).toMatch(/superseded/i);
    expect(await appliedIds(t)).not.toContain('0110-paused');
    expect(await categoryIds(t, 'paused')).toEqual([]);
    expect(await pendingSteps(t)).toEqual([]);
    expect(await lockToken()).toBe(resultB.summary?.token);
  });

  // Codex review of #75: the case above stops before the step's transaction. This one is
  // inside it: run T0's step transaction has passed the runner's own fence (read from
  // migrate.py) and written, then run B takes over and finishes, then T0 commits. The fence's
  // lock-row write is what makes that commit conflict; without it the stale step would commit.
  it('a step transaction already past the fence can’t commit after a newer run took over', async () => {
    const runner = await readFile(join(SCHEMA_DIR, 'migrate.py'), 'utf8');
    const fence = /^FENCE = """\n([\s\S]*?)"""/m.exec(runner)?.[1];
    if (!fence) throw new Error('FENCE not found in migrate.py');
    expect((await t.runMigration(t.params())).exitCode).toBe(0);
    const t0 = await lockToken();

    const migrator = await t.migrator();
    const step = await migrator.beginTransaction();
    try {
      await step
        .query(`${fence};\n${category('stale')}`, { migration_token: t0 })
        .collect();
      const b = await t.runMigration(t.params()); // takes the lock and finishes
      expect(b.exitCode).toBe(0);
      expect(await lockToken()).not.toBe(t0);
      await expect(step.commit()).rejects.toThrow();
    } finally {
      await step.cancel().catch(() => undefined);
    }
    expect(await categoryIds(t, 'stale')).toEqual([]);
  });

  it('a rollback to an older bundle is simply a newer run, and succeeds', async () => {
    const newer = await bundleWith({
      'data/0114-newer.surql': category('newer'),
    });
    expect(await t.migrate(t.params(), { bundleDir: newer })).toMatchObject({
      applied: ['0114-newer'],
    });
    const rolledBack = await t.runMigration(t.params()); // the older bundle
    expect(rolledBack.exitCode).toBe(0);
    expect(rolledBack.output).toContain(
      "_migration:0114-newer was applied but its script isn't in the bundle",
    );
  });
});

// ---------------------------------------------------------------- Clerk

describe('Clerk access (person sessions)', () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await TestDatabase.create({ migrate: false });
    await t.migrate(t.params({ clerk_jwt_public_key: null }));
    await t.createServices();
    await createPeople(t, { ann: 'user_ann' });
  });
  afterAll(() => t?.close());

  const accesses = async () =>
    Object.keys(
      (
        await rows<{ accesses: Record<string, string> }>(
          await t.migrator(),
          'INFO FOR DB',
        )
      )[0].accesses,
    ).sort();

  it('without a key there is no clerk access, so no token opens a person session', async () => {
    expect(await accesses()).toEqual(['svc']);
    await expect(t.person('user_ann')).rejects.toThrow();
  });

  it('with the key set, Clerk tokens work; unsetting it closes them again', async () => {
    expect((await t.migrate(t.params())).clerk).toBe(true);
    expect(await accesses()).toEqual(['clerk', 'svc']);
    const ann: Surreal = await t.person('user_ann');
    expect(await rows(ann, 'RETURN $auth')).toEqual(['user:ann']);

    expect(
      (await t.migrate(t.params({ clerk_jwt_public_key: null }))).clerk,
    ).toBe(false);
    expect(await accesses()).toEqual(['svc']);
    await expect(t.person('user_ann')).rejects.toThrow();
  });
});

// ---------------------------------------------------------------- the real restart

const hasDocker = (() => {
  try {
    execFileSync('docker', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/**
 * P1-1 (round 1) and P2 (round 2) on a dedicated container with a persistent volume, restarted
 * with `--import-file` as the StatefulSet does: the restart ends old sessions; a failed init
 * (runtime or syntax error) keeps the old identities and leaves the check not Ready.
 */
(hasDocker ? describe : describe.skip)(
  'D13 B cutover: restart with the startup init',
  () => {
    const name = `surreal-cutover-${randomBytes(4).toString('hex')}`;
    const rootPassword = surrealTestLogin().pass;
    let initDir: string;
    let t: TestDatabase;
    let oldEditor: Surreal;
    const oldPassword = randomBytes(12).toString('hex');
    const handles: TestDatabase[] = [];

    async function start(withInit: boolean): Promise<string> {
      execFileSync('docker', [
        'run',
        '--detach',
        '--name',
        name,
        '--user',
        'root',
        '--publish',
        '127.0.0.1::8000',
        '--volume',
        `${name}:/data`,
        '--volume',
        `${initDir}:/init:ro`,
        '--env',
        'SURREAL_USER=root',
        '--env',
        `SURREAL_PASS=${rootPassword}`,
        pinnedSurrealImage(),
        'start',
        ...(withInit ? ['--import-file=/init/init.surql'] : []),
        'rocksdb:/data/db',
      ]);
      const port = execFileSync('docker', ['port', name, '8000/tcp'], {
        encoding: 'utf8',
      })
        .trim()
        .split('\n')[0]
        .split(':')
        .pop();
      const http = `http://127.0.0.1:${port}`;
      const auth = Buffer.from(`root:${rootPassword}`).toString('base64');
      for (const deadline = Date.now() + 30_000; ;) {
        try {
          const r = await fetch(`${http}/sql`, {
            method: 'POST',
            body: 'RETURN 1',
            headers: {
              Accept: 'application/json',
              Authorization: `Basic ${auth}`,
            },
          });
          if (r.ok) break; // 503 while starting up, i.e. while the init runs
        } catch {
          // not listening yet
        }
        if (Date.now() > deadline)
          throw new Error('cutover container not ready');
        await new Promise((r) => setTimeout(r, 200));
      }
      return `ws://127.0.0.1:${port}`;
    }
    const stop = () => removeTestContainer(name);
    /**
     * Restart with an init script; the new handle keeps the credentials. Connections opened
     * before are NOT closed here: only the restart may end them.
     */
    async function restartWith(init: string): Promise<void> {
      await writeFile(join(initDir, 'init.surql'), init, { mode: 0o644 });
      handles.push(t);
      stop();
      const url = await start(true);
      t = Object.assign(TestDatabase.at(url, 'heisreal', 'main'), {
        migratorPassword: t.migratorPassword,
        backupPassword: t.backupPassword,
        servicePasswords: t.servicePasswords,
      });
    }

    beforeAll(async () => {
      initDir = await mkdtemp(join(tmpdir(), 'cutover-init-'));
      // Before: the pre-D13 per-service system users, and an EDITOR session open on one.
      const url = await start(false);
      t = TestDatabase.at(url, 'heisreal', 'main');
      await run(
        await t.root(),
        `DEFINE NAMESPACE heisreal; USE NS heisreal; DEFINE DATABASE main; USE NS heisreal DB main;
         DEFINE USER api_admin ON DATABASE PASSWORD '${oldPassword}' ROLES EDITOR;
         DEFINE USER api_read ON DATABASE PASSWORD '${oldPassword}' ROLES VIEWER;
         DEFINE TABLE secret SCHEMALESS PERMISSIONS NONE; CREATE secret:x;`,
      );
      oldEditor = await t.systemUser('api_admin', oldPassword);
      expect(await rows(oldEditor, 'SELECT VALUE id FROM secret')).toEqual([
        'secret:x',
      ]);
      // The cutover: the rendered init (real template, real namespace) at startup.
      await restartWith(
        await renderInit(t, 'cutover-1', { namespace: 'heisreal' }),
      );
    }, 90_000);
    afterAll(async () => {
      await t?.close().catch(() => undefined);
      for (const h of handles) await h.closeConnections();
      stop();
      execFileSync('docker', ['volume', 'rm', '--force', name], {
        stdio: 'ignore',
      });
      await rm(initDir, { recursive: true, force: true });
    });

    it('the old EDITOR session opened before the cutover can no longer act', async () => {
      await expect(
        oldEditor.query('SELECT * FROM secret').collect(),
      ).rejects.toThrow();
      await expect(
        oldEditor
          .query('REMOVE EVENT testimonyConsent_kept ON testimonyConsent')
          .collect(),
      ).rejects.toThrow();
    });

    it.each(['api_admin', 'api_read'])(
      'a new %s login is refused',
      async (user) => {
        await expect(t.systemUser(user, oldPassword)).rejects.toThrow();
      },
    );

    it('the identity check is Ready, then the migrate Job runs and every service signs in', async () => {
      expect(await t.identityCheck(t.credentials(), 'cutover-1')).toMatchObject(
        {
          ready: true,
        },
      );
      const result = await t.runMigration(
        t.params({ identity_hash: 'cutover-1' }),
        { env: JOB_ENV },
      );
      expect(result.exitCode).toBe(0);
      expect(result.summary).toMatchObject({ applied: SEEDS });
      for (const service of SERVICES) {
        expect(await rows(await t.service(service), 'RETURN $auth')).toEqual([
          `service:${service}`,
        ]);
      }
    });

    it('a restart whose init fails at runtime keeps the old identities and is not Ready', async () => {
      const previous = new Map(t.servicePasswords);
      for (const s of SERVICES)
        t.servicePasswords.set(s, randomBytes(18).toString('hex'));
      await restartWith(
        await renderInit(t, 'cutover-2', {
          namespace: 'heisreal',
          breakApiUser: true,
        }),
      );
      expect(
        await rows(
          await t.migrator(),
          'SELECT VALUE hash FROM _identity:current',
        ),
      ).toEqual(['cutover-1']);
      const check = await t.identityCheck(t.credentials(), 'cutover-2');
      expect(check.ready).toBe(false);
      expect(check.output).toContain('NOT READY');
      expect(
        await rows(
          await t.service('api_user', previous.get('api_user')),
          'RETURN $auth',
        ),
      ).toEqual(['service:api_user']); // the old password still works: nothing changed
      t.servicePasswords = previous;
    });

    it('a restart with a syntactically invalid init is not Ready', async () => {
      await restartWith('THIS IS NOT SURREALQL;\n');
      expect((await t.identityCheck(t.credentials(), 'cutover-3')).ready).toBe(
        false,
      );
      // …while the server itself answers /health (why readiness can't rely on it).
      const health = await fetch(`${t.url.replace(/^ws/, 'http')}/health`);
      expect(health.status).toBe(200);
    });
  },
);
