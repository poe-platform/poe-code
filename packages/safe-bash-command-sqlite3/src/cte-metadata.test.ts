import assert from "node:assert/strict";
import test from "node:test";
import { SqliteDatabase } from "./engine.js";

const setup = "CREATE TABLE source(n TEXT COLLATE NOCASE); INSERT INTO source VALUES('Ada'),('Bob'),('42');";
for (const body of [
  "WITH c AS (SELECT n FROM source) SELECT n FROM c",
  "WITH c(x) AS (SELECT n AS renamed FROM source) SELECT x AS n FROM c",
  "WITH c AS (SELECT n FROM source), d(x) AS (SELECT n FROM c) SELECT x AS n FROM d",
  "WITH c AS MATERIALIZED (SELECT n FROM source) SELECT n FROM c",
  "WITH c AS (SELECT n FROM source) SELECT n FROM (SELECT * FROM c)",
]) {
  test(`CTE source metadata survives views and reopen: ${body}`, () => {
    const db = new SqliteDatabase();
    db.exec(`${setup} CREATE VIEW v AS ${body};`);
    const reopened = new SqliteDatabase();
    reopened.loadFromBytes(db.serializeToBytes());
    for (const database of [db, reopened]) {
      for (const source of [`(${body})`, "v"]) {
        assert.deepEqual(database.exec(`SELECT n IS NOT DISTINCT FROM 'ADA', n = 42, +n = 42 FROM ${source}`)[0]!.rows,
          [[1, 0, 0], [0, 0, 0], [0, 1, 0]]);
        assert.deepEqual(database.exec(`SELECT n FROM ${source} WHERE n = 'ADA'`)[0]!.rows, [["Ada"]]);
        assert.deepEqual(database.exec(`SELECT n FROM ${source} WHERE n = 42`)[0]!.rows, [["42"]]);
      }
    }
  });
}

test("CTE expression projections do not acquire source affinity", () => {
  const db = new SqliteDatabase();
  db.exec(setup);
  assert.deepEqual(db.exec("WITH c AS (SELECT +n AS n FROM source) SELECT n = 42, n = 'ADA' FROM c")[0]!.rows,
    [[0, 1], [0, 0], [0, 0]]);
});

for (const [type, value, comparison] of [
  ["INTEGER", "1", "'01'"],
  ["TEXT", "'1'", "1"],
  ["TEXT COLLATE RTRIM", "'a '", "'a'"],
] as const) {
  test(`CTE metadata in qualified comparisons: ${type}`, () => {
    const db = new SqliteDatabase();
    db.exec(`CREATE TABLE source(n ${type}); INSERT INTO source VALUES(${value});`);
    for (const projection of ["n", "n AS renamed"]) {
      assert.deepEqual(db.exec(`WITH c(x) AS (SELECT ${projection} FROM source)
        SELECT q.x = ${comparison} FROM c AS q WHERE q.x = ${comparison}`)[0]!.rows, [[1]]);
    }
  });
}

test("empty CTE schemas retain collation for compound comparisons", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE source(n TEXT COLLATE NOCASE);");
  assert.deepEqual(db.exec(`WITH c(x) AS (SELECT n FROM source)
    SELECT x FROM c UNION SELECT 'Ada' UNION SELECT 'ADA'`)[0]!.rows, [["ADA"]]);
  db.exec("CREATE VIEW v AS WITH c(x) AS (SELECT n FROM source) SELECT x FROM c;");
  assert.deepEqual(db.exec("SELECT x FROM v UNION SELECT 'Ada' UNION SELECT 'ADA'")[0]!.rows, [["ADA"]]);
});

test("view guards allow repeated reads and recover after errors", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE VIEW v AS SELECT n FROM t");
  assert.throws(() => db.exec("SELECT * FROM v"), /no such table/);
  db.exec("CREATE TABLE t(n); INSERT INTO t VALUES(7)");
  assert.deepEqual(db.exec("SELECT * FROM v; SELECT * FROM v").map(result => result.rows), [[[7]], [[7]]]);
  assert.deepEqual(db.exec("SELECT a.n,b.n FROM v a JOIN v b")[0]!.rows, [[7,7]]);
});

for (const definition of [
  "CREATE VIEW v AS SELECT * FROM v",
  "CREATE VIEW v AS SELECT * FROM w; CREATE VIEW w AS SELECT * FROM v",
]) test(`view cycles fail without overflowing the stack: ${definition}`, () => {
  const db = new SqliteDatabase();
  db.exec(definition);
  assert.throws(() => db.exec("SELECT * FROM v"), /circularly defined/);
  db.exec("DROP VIEW v; CREATE VIEW v AS SELECT 7 AS n");
  assert.deepEqual(db.exec("SELECT * FROM v")[0]!.rows, [[7]]);
});
