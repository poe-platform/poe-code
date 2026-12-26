import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import init from "@sqlite.org/sqlite-wasm";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {SqliteDatabase} from "./engine.js";
import {createSqlite3Command} from "./index.js";

const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
const sqlite = await init({wasmBinary} as Parameters<typeof init>[0]);

const cases = [
  {name: "direct", view: "SELECT a FROM t", query: "SELECT * FROM v", columns: ["b"], rows: [[7]]},
  {name: "qualified alias", view: "SELECT x.a AS result FROM t AS x", query: "SELECT * FROM v", columns: ["result"], rows: [[7]]},
  {name: "aliases and literals", view: "SELECT a AS a, 'a' AS literal FROM t ORDER BY a", query: "SELECT * FROM v", columns: ["a", "literal"], rows: [[7, "a"]]},
  {name: "other table", view: "SELECT x.a AS result, u.a AS other FROM t x JOIN u ON x.a = u.a", query: "SELECT * FROM v", columns: ["result", "other"], rows: [[7, 7]]},
  {name: "quoted identifiers", view: 'SELECT "x"."a" AS "a" FROM "t" AS "x"', query: "SELECT * FROM v", columns: ["a"], rows: [[7]]},
  {name: "schema qualifier", view: "SELECT main.t.a FROM main.t", query: "SELECT * FROM v", columns: ["b"], rows: [[7]]},
  {name: "correlated subquery", view: "SELECT (SELECT x.a + u.a FROM u) AS result FROM t x", query: "SELECT * FROM v", columns: ["result"], rows: [[14]]},
  {name: "derived alias", view: "SELECT a FROM (SELECT a AS a FROM t)", query: "SELECT * FROM v", columns: ["a"], rows: [[7]]},
  {name: "CTE shadow", view: "WITH t(a) AS (SELECT a FROM u) SELECT a FROM t", query: "SELECT * FROM v", columns: ["a"], rows: [[7]]},
  {name: "CTE source", view: "WITH c(result) AS (SELECT a FROM t) SELECT result FROM c", query: "SELECT * FROM v", columns: ["result"], rows: [[7]]},
  {name: "wildcard", view: "SELECT * FROM t", query: "SELECT * FROM v", columns: ["b"], rows: [[7]]},
  {name: "filters and grouping", view: "SELECT a, count(*) AS n FROM t WHERE a > 0 GROUP BY a HAVING a > 0 ORDER BY a", query: "SELECT * FROM v", columns: ["b", "n"], rows: [[7, 1]]},
  {name: "same named table alias", view: "SELECT a.a AS a FROM t AS a", query: "SELECT * FROM v", columns: ["a"], rows: [[7]]},
  {name: "implicit output alias", view: "SELECT a a FROM t ORDER BY a", query: "SELECT * FROM v", columns: ["a"], rows: [[7]]},
  {name: "nested shadow", view: "SELECT (SELECT a FROM u) AS result FROM t", query: "SELECT * FROM v", columns: ["result"], rows: [[7]]},
  {name: "compound query", view: "SELECT a AS result FROM t UNION ALL SELECT a FROM u", query: "SELECT * FROM v", columns: ["result"], rows: [[7], [7]]},
  {name: "window", view: "SELECT a, sum(a) OVER (PARTITION BY a ORDER BY a) AS total FROM t", query: "SELECT * FROM v", columns: ["b", "total"], rows: [[7, 7]]},
  {name: "double quoted literal", view: 'SELECT a, "b" AS literal FROM t', query: "SELECT * FROM v", columns: ["b", "literal"], rows: [[7, "b"]]},
];

for (const c of cases) test(`column rename rewrites views: ${c.name}`, () => {
  const db = new SqliteDatabase();
  db.exec(`CREATE TABLE t(a); INSERT INTO t VALUES(7); CREATE TABLE u(a); INSERT INTO u VALUES(7);
    CREATE VIEW unrelated AS SELECT a FROM u; CREATE VIEW constant AS SELECT 'a' AS a;
    CREATE VIEW v AS ${c.view}`);
  const unrelated = db.views.get("unrelated")!.sql;
  const constant = db.views.get("constant")!.sql;
  db.loadFromBytes(db.serializeToBytes());
  db.exec("ALTER TABLE t RENAME COLUMN a TO b");
  assert.equal(db.views.get("unrelated")!.sql, unrelated);
  assert.equal(db.views.get("constant")!.sql, constant);
  const bytes = db.serializeToBytes();
  for (const reopen of [false, true]) {
    if (reopen) db.loadFromBytes(bytes);
    assert.deepEqual(db.exec(c.query)[0], {columns: c.columns, rows: c.rows});
  }
  const native = new sqlite.oo1.DB();
  try {
    const pointer = sqlite.wasm.allocFromTypedArray(bytes);
    assert.equal(sqlite.capi.sqlite3_deserialize(native, "main", pointer, bytes.length, bytes.length,
      sqlite.capi.SQLITE_DESERIALIZE_FREEONCLOSE), 0);
    assert.deepEqual(native.selectArrays(c.query), c.rows);
    assert.deepEqual(native.selectArrays("PRAGMA integrity_check"), [["ok"]]);
  } finally { native.close(); }
});

for (const [name, setup, error] of [
  ["ambiguous destination", "CREATE TABLE u(b); CREATE VIEW v AS SELECT a FROM t, u", /ambiguous column name: b/],
  ["invalid existing view", "CREATE VIEW v AS SELECT missing FROM t", /no such column: missing/],
  ["dependent view", "CREATE VIEW v AS SELECT a FROM t; CREATE VIEW w AS SELECT a FROM v", /no such column: a/],
  ["derived column", "CREATE VIEW v AS SELECT a FROM (SELECT a FROM t)", /no such column: a/],
  ["join using", "CREATE TABLE u(a); CREATE VIEW v AS SELECT a FROM t JOIN u USING(a)", /cannot join using column a/],
  ["self join using", "CREATE VIEW v AS SELECT a FROM t x JOIN t y USING(a)", /cannot join using column a/],
  ["duplicate column", "ALTER TABLE t ADD b", /duplicate column name: b/],
] as const) test(`column rename rejects ${name} atomically`, () => {
  const db = new SqliteDatabase();
  db.exec(`CREATE TABLE t(a); INSERT INTO t VALUES(7); ${setup}`);
  for (const begin of ["", "BEGIN", "SAVEPOINT saved"]) {
    if (begin) db.exec(begin);
    const bytes = db.serializeToBytes();
    assert.throws(() => db.exec("ALTER TABLE t RENAME COLUMN a TO b"), error);
    assert.deepEqual(db.serializeToBytes(), bytes);
    assert.equal(db.exec("SELECT a FROM t")[0]!.rows[0]![0], 7);
    if (begin === "BEGIN") db.exec("ROLLBACK");
    if (begin.startsWith("SAVEPOINT")) db.exec("ROLLBACK TO saved; RELEASE saved");
  }
});

test("column rename preserves view headers and escaped identifiers", () => {
  const db = new SqliteDatabase();
  db.exec('CREATE TABLE "odd table"("old column"); INSERT INTO "odd table" VALUES(7); CREATE VIEW "old column"("old column") AS SELECT [old column] FROM "odd table"');
  db.exec('ALTER TABLE "odd table" RENAME "old column" TO "new ""column"');
  assert.equal(db.views.get("old column")!.sql, 'CREATE VIEW "old column"("old column") AS SELECT "new ""column" FROM "odd table"');
  db.loadFromBytes(db.serializeToBytes());
  assert.deepEqual(db.exec('SELECT * FROM "old column"')[0], {columns: ["old column"], rows: [[7]]});
});

test("column rename follows main and temporary view bindings", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(a); INSERT INTO t VALUES(7); CREATE TEMP TABLE t(a); INSERT INTO temp.t VALUES(9); CREATE VIEW v AS SELECT a FROM t; CREATE TEMP VIEW tv AS SELECT a FROM t");
  db.exec("ALTER TABLE main.t RENAME a TO b");
  assert.deepEqual(db.exec("SELECT * FROM main.v")[0], {columns: ["b"], rows: [[7]]});
  assert.deepEqual(db.exec("SELECT * FROM temp.tv")[0], {columns: ["a"], rows: [[9]]});
  db.exec("ALTER TABLE temp.t RENAME a TO c");
  assert.deepEqual(db.exec("SELECT * FROM main.v")[0], {columns: ["b"], rows: [[7]]});
  assert.deepEqual(db.exec("SELECT * FROM temp.tv")[0], {columns: ["c"], rows: [[9]]});
});

test("rolling back a successful column rename restores view SQL and rows", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(a); INSERT INTO t VALUES(7); CREATE VIEW v AS SELECT a FROM t");
  const bytes = db.serializeToBytes();
  for (const begin of ["BEGIN", "SAVEPOINT saved"]) {
    db.exec(`${begin}; ALTER TABLE t RENAME a TO b`);
    assert.deepEqual(db.exec("SELECT * FROM v")[0], {columns: ["b"], rows: [[7]]});
    db.exec(begin === "BEGIN" ? "ROLLBACK" : "ROLLBACK TO saved; RELEASE saved");
    assert.deepEqual(db.serializeToBytes(), bytes);
  }
  db.exec("ALTER TABLE t RENAME a TO a");
  assert.deepEqual(db.exec("SELECT * FROM v")[0], {columns: ["a"], rows: [[7]]});
});

test("sqlite3 reopens a renamed view in separate command invocations", async () => {
  const fs = createMemoryFuseFileSystem();
  async function run(sql: string) {
    let stdout = "", stderr = "";
    const result = await createSqlite3Command().execute({
      command: "sqlite3", ...createCommandArguments(["-json", "/views.db", sql]),
      cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    return {code: result.exitCode, stdout, stderr};
  }
  assert.deepEqual(await run("CREATE TABLE t(a); INSERT INTO t VALUES(7); CREATE VIEW v AS SELECT a FROM t"), {code: 0, stdout: "", stderr: ""});
  assert.deepEqual(await run("ALTER TABLE t RENAME COLUMN a TO b"), {code: 0, stdout: "", stderr: ""});
  assert.deepEqual(await run("SELECT * FROM v"), {code: 0, stdout: '[{"b":7}]\n', stderr: ""});
  assert.deepEqual(await run("ALTER TABLE t RENAME TO renamed"), {code: 0, stdout: "", stderr: ""});
  assert.deepEqual(await run("SELECT * FROM v"), {code: 0, stdout: '[{"b":7}]\n', stderr: ""});
});
