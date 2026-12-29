import { rows, run, TestDatabase } from './support/harness';

/**
 * The SurrealDB 3.2.4 behaviours the schema and queries work around (libs/database/SURREALDB-NOTES.md),
 * pinned on scratch tables so an engine upgrade shows which still
 * hold. A failure here means the engine changed: update that gotcha and the code relying on it.
 */
describe('SurrealDB gotchas the schema relies on', () => {
  let t: TestDatabase;
  let migrator: Awaited<ReturnType<TestDatabase['migrator']>>;
  const plan = async (sql: string) =>
    JSON.stringify(await run(migrator, sql)).replace(/\s+/g, ' ');

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
  });
  afterAll(() => t?.close());

  describe('queries and indexes', () => {
    beforeAll(async () => {
      await run(
        migrator,
        `DEFINE TABLE gotcha_tag SCHEMALESS; DEFINE TABLE gotcha_item SCHEMALESS;
         DEFINE INDEX gotcha_item_refs ON gotcha_item FIELDS refs.*;
         DEFINE INDEX gotcha_item_names ON gotcha_item FIELDS names.*;
         CREATE gotcha_tag:a;
         CREATE gotcha_item:1 SET refs = [gotcha_tag:a], names = ['a'];`,
      );
    });

    it('finds nothing with CONTAINS over an element index on record links, but works over strings', async () => {
      expect(
        await rows(
          migrator,
          'SELECT VALUE id FROM gotcha_item WHERE refs CONTAINS gotcha_tag:a',
        ),
      ).toEqual([]);
      expect(
        await rows(
          migrator,
          `SELECT VALUE record::id(id) FROM gotcha_item WHERE names CONTAINS 'a'`,
        ),
      ).toEqual([1]);
    });

    it('uses no index for a query inside a closure', async () => {
      const query =
        'SELECT VALUE id FROM gotcha_item WHERE names CONTAINS $n LIMIT 1 EXPLAIN';
      expect(await plan(`LET $n = 'a'; ${query};`)).toContain('IndexScan');
      const inClosure = await plan(`RETURN ['a'].map(|$n| (${query}));`);
      expect(inClosure).toContain('Iterate Table');
      expect(inClosure).not.toContain('gotcha_item_names');
    });

    it('reads the whole table, even with the index named, when the value compared is a path', async () => {
      await run(
        migrator,
        `DEFINE TABLE gotcha_job SCHEMALESS;
         DEFINE INDEX gotcha_job_file ON gotcha_job FIELDS file, kind;
         CREATE gotcha_job:1 SET file = gotcha_tag:a, kind = 'check';`,
      );
      const query = (value: string) =>
        `SELECT VALUE id FROM gotcha_job WITH INDEX gotcha_job_file WHERE file = ${value} EXPLAIN`;
      const story = 'LET $s = { file: gotcha_tag:a };';
      expect(await plan(`${story} ${query('$s.file')};`)).not.toContain(
        'IndexScan',
      );
      expect(
        await plan(`${story} LET $file = $s.file; ${query('$file')};`),
      ).toContain('IndexScan');
    });

    it('scans an index from the top when the cursor condition has an OR', async () => {
      await run(
        migrator,
        `DEFINE TABLE gotcha_log SCHEMALESS;
         DEFINE INDEX gotcha_log_at ON gotcha_log FIELDS status, at;
         CREATE gotcha_log:1 SET status = 'ok', at = 1;`,
      );
      const select = `SELECT id, at FROM gotcha_log WHERE status = 'ok'`;
      const page = 'ORDER BY at DESC LIMIT 1 EXPLAIN';
      expect(await plan(`${select} AND at < 5 ${page}`)).toContain(
        `"access":"['ok'] LessThan 5"`,
      );
      const withOr = await plan(
        `${select} AND (at < 5 OR (at = 5 AND id < gotcha_log:9)) ${page}`,
      );
      expect(withOr).toContain(`"access":"['ok']"`);
      expect(withOr).toContain('Filter');
    });

    it("answers an IF block's one-row SELECT as the row itself", async () => {
      const one = '(SELECT VALUE id FROM gotcha_item WHERE id = gotcha_item:1)';
      const [plain, inIf, flattened] = await run(
        migrator,
        `RETURN ${one}; RETURN IF true { ${one} };
         RETURN array::flatten([IF true { ${one} }]);`,
      );
      expect(plain).toEqual(['gotcha_item:1']);
      expect(inIf).toBe('gotcha_item:1');
      expect(flattened).toEqual(['gotcha_item:1']);
    });
  });

  describe('fields and values', () => {
    it("reads the outer query's record as $parent in a computed field read inside a subquery", async () => {
      await run(
        migrator,
        `DEFINE TABLE gotcha_owner SCHEMALESS; DEFINE TABLE gotcha_note SCHEMALESS;
         DEFINE FIELD viaParent ON gotcha_note COMPUTED $parent.kind;
         DEFINE FIELD viaOwn ON gotcha_note COMPUTED kind;
         CREATE gotcha_owner:p SET kind = 'owner';
         CREATE gotcha_note:1 SET kind = 'note', owner = gotcha_owner:p;`,
      );
      const [nested] = await rows<{
        notes: { viaParent: string; viaOwn: string }[];
      }>(
        migrator,
        `SELECT (SELECT viaParent, viaOwn FROM gotcha_note WHERE owner = $parent.id) AS notes
         FROM gotcha_owner:p`,
      );
      expect(nested.notes).toEqual([{ viaParent: 'owner', viaOwn: 'note' }]);
    });

    it("lets a caller's bound variable shadow a DEFINE PARAM inside a function", async () => {
      await run(
        migrator,
        `DEFINE PARAM $gotcha_p VALUE 1;
         DEFINE FUNCTION fn::gotcha::read_p() { RETURN $gotcha_p };`,
      );
      const results = await run(
        migrator,
        'RETURN fn::gotcha::read_p(); LET $gotcha_p = 2; RETURN fn::gotcha::read_p();',
      );
      expect([results[0], results[2]]).toEqual([1, 2]);
    });

    it('shows an event and a field VALUE the query’s parameters, but not a function they call', async () => {
      await run(
        migrator,
        `DEFINE FUNCTION fn::gotcha::read_q() { RETURN $gotcha_q };
         DEFINE TABLE gotcha_q SCHEMAFULL;
         DEFINE FIELD direct ON gotcha_q VALUE $gotcha_q = true;
         DEFINE FIELD called ON gotcha_q VALUE fn::gotcha::read_q() = true;
         DEFINE TABLE gotcha_q_seen SCHEMALESS;
         DEFINE EVENT gotcha_q ON gotcha_q WHEN true THEN {
           CREATE gotcha_q_seen:1 SET direct = $gotcha_q = true,
             called = fn::gotcha::read_q() = true };`,
      );
      const vars = { gotcha_q: true };
      expect(await rows(migrator, 'RETURN fn::gotcha::read_q()', vars)).toEqual(
        [true],
      );
      expect(
        await rows(
          migrator,
          'CREATE gotcha_q RETURN VALUE { direct: direct, called: called }',
          vars,
        ),
      ).toEqual([{ direct: true, called: false }]);
      expect(
        await rows(migrator, 'SELECT direct, called FROM gotcha_q_seen'),
      ).toEqual([{ direct: true, called: false }]);
    });

    it('takes a client value for DEFAULT, never for VALUE; REMOVE FIELD keeps stored values', async () => {
      await run(
        migrator,
        `DEFINE TABLE gotcha_f SCHEMAFULL;
         DEFINE FIELD d ON gotcha_f TYPE int DEFAULT 1;
         DEFINE FIELD v ON gotcha_f TYPE int VALUE 1;
         DEFINE FIELD gone ON gotcha_f TYPE option<int>;
         CREATE gotcha_f:1 SET d = 7, v = 7, gone = 5;
         REMOVE FIELD gone ON gotcha_f;`,
      );
      expect(await rows(migrator, 'SELECT d, v, gone FROM gotcha_f:1')).toEqual(
        [{ d: 7, v: 1, gone: 5 }],
      );
    });

    it("stores undefined keys in array<object> items once an item field is defined, and none before (a nested object's are refused)", async () => {
      await run(
        migrator,
        `DEFINE TABLE gotcha_bare SCHEMAFULL;
         DEFINE FIELD arr ON gotcha_bare TYPE option<array<object>>;`,
      );
      await expect(
        run(migrator, 'CREATE gotcha_bare:1 SET arr = [{ a: 1 }]'),
      ).rejects.toThrow(/no such field/);
      await run(
        migrator,
        `DEFINE TABLE gotcha_a SCHEMAFULL;
         DEFINE FIELD arr ON gotcha_a TYPE array<object>;
         DEFINE FIELD arr.*.a ON gotcha_a TYPE int;
         DEFINE FIELD o ON gotcha_a TYPE option<object>;
         DEFINE FIELD o.a ON gotcha_a TYPE option<int>;
         CREATE gotcha_a:1 SET arr = [{ a: 1, b: 2 }];`,
      );
      expect(await rows(migrator, 'SELECT VALUE arr FROM gotcha_a:1')).toEqual([
        [{ a: 1, b: 2 }],
      ]);
      await expect(
        run(migrator, 'CREATE gotcha_a:2 SET arr = [], o = { a: 1, b: 2 }'),
      ).rejects.toThrow(/no such field/);
    });

    it('runs a field VALUE for a nested SET, with the whole new field and the old one', async () => {
      await run(
        migrator,
        `DEFINE TABLE gotcha_seen SCHEMALESS; DEFINE TABLE gotcha_n SCHEMALESS;
         DEFINE FIELD m ON gotcha_n VALUE {
           CREATE gotcha_seen SET now = $value, before = $before; RETURN $value
         };
         CREATE gotcha_n:1 SET m = { a: 1 };
         DELETE gotcha_seen;
         UPDATE gotcha_n:1 SET m.a = 2;`,
      );
      expect(
        await rows(migrator, 'SELECT now, before FROM gotcha_seen'),
      ).toEqual([{ now: { a: 2 }, before: { a: 1 } }]);
    });
  });

  describe('sessions', () => {
    it('gives a service session $auth but no $auth.id; events run elevated, functions as the caller', async () => {
      await run(
        migrator,
        `DEFINE TABLE gotcha_secret SCHEMALESS PERMISSIONS NONE;
         DEFINE TABLE gotcha_open SCHEMALESS PERMISSIONS FULL;
         DEFINE EVENT gotcha_open_copy ON gotcha_open WHEN $event = 'CREATE' THEN {
           CREATE gotcha_secret SET from = $after.id
         };
         DEFINE FUNCTION fn::gotcha::secrets() { RETURN count(SELECT id FROM gotcha_secret) };`,
      );
      const service = await t.service('api_user');
      const [auth, authId] = await run(
        service,
        'RETURN record::id($auth); RETURN $auth.id;',
      );
      expect(auth).toBe('api_user');
      expect(authId).toBeUndefined(); // NONE

      await run(service, 'CREATE gotcha_open:1');
      expect(await run(migrator, 'RETURN fn::gotcha::secrets()')).toEqual([1]);
      expect(await run(service, 'RETURN fn::gotcha::secrets()')).toEqual([0]);
    });

    it("sees every row from a query in a permission clause, and checks an update's rule on the new row too", async () => {
      await run(
        migrator,
        `DEFINE TABLE gotcha_hidden SCHEMALESS PERMISSIONS NONE;
         CREATE gotcha_hidden:1;
         DEFINE FUNCTION fn::gotcha::hidden() { RETURN count(SELECT id FROM gotcha_hidden) };
         DEFINE TABLE gotcha_gate SCHEMALESS PERMISSIONS FOR select FULL,
           FOR create WHERE fn::gotcha::hidden() > 0
             AND array::len(SELECT id FROM gotcha_hidden) > 0,
           FOR update WHERE open = true;
         CREATE gotcha_gate:open SET open = true;`,
      );
      const service = await t.service('api_user');
      // The caller sees no hidden row, but the create rule's function and subquery do.
      expect(await run(service, 'RETURN fn::gotcha::hidden()')).toEqual([0]);
      expect(await rows(service, 'CREATE gotcha_gate:made')).toHaveLength(1);
      // The old row passes the update rule and the new one doesn't: not applied.
      expect(
        await rows(service, 'UPDATE gotcha_gate:open SET open = false'),
      ).toEqual([]);
      expect(
        await rows(migrator, 'SELECT VALUE open FROM gotcha_gate:open'),
      ).toEqual([true]);
    });
  });
});
