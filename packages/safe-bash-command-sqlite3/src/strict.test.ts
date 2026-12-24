import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { SqliteConstraintError, SqliteDatabase } from "./engine.js";
import { createSqlite3Command } from "./index.js";

test("sqlite3 rejects text in a STRICT integer column without printing the invalid value", async () => {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:",
      "CREATE TABLE t(n INTEGER) STRICT; INSERT INTO t VALUES('wrong'); SELECT n FROM t;"]),
    cwd: "/", env: { LC_ALL: "C", TZ: "UTC" }, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.deepEqual([result.exitCode, stdout, stderr],
    [19, "", "Error: stepping, cannot store TEXT value in INTEGER column t.n (19)\n"]);
});

for (const [type, value, storage] of [
  ["INTEGER", "'wrong'", "TEXT"], ["INT", "1.5", "REAL"],
  ["INTEGER", "9223372036854775808", "REAL"], ["INTEGER", "x'31'", "BLOB"],
  ["REAL", "'wrong'", "TEXT"], ["TEXT", "x'31'", "BLOB"], ["BLOB", "'wrong'", "TEXT"]
]) test(`STRICT ${type} rejects ${value} before storing a row`, () => {
  const db = new SqliteDatabase();
  db.exec(`CREATE TABLE t(n ${type}) STRICT`);
  assert.throws(() => db.exec(`INSERT INTO t VALUES(${value})`),
    new SqliteConstraintError(`cannot store ${storage} value in ${type} column t.n`));
  assert.deepEqual(db.exec("SELECT n FROM t")[0]!.rows, []);
});

for (const statement of [
  "INSERT INTO t VALUES(3, 'wrong')",
  "INSERT INTO t SELECT 3, 'wrong'",
  "WITH v(n) AS (VALUES('wrong')) INSERT INTO t SELECT 3, n FROM v",
  "UPDATE t SET n='wrong' WHERE id=1",
  "UPDATE OR IGNORE t SET n='wrong' WHERE id=1",
  "WITH v(n) AS (VALUES('wrong')) UPDATE t SET n=(SELECT n FROM v) WHERE id=1",
  "INSERT INTO t VALUES(1, 10) ON CONFLICT(id) DO UPDATE SET n='wrong'"
]) test(`STRICT validation preserves existing rows: ${statement}`, () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(id INTEGER PRIMARY KEY, n INTEGER) STRICT; INSERT INTO t VALUES(1, 10),(2, 20)");
  assert.throws(() => db.exec(statement),
    new SqliteConstraintError("cannot store TEXT value in INTEGER column t.n"));
  assert.deepEqual(db.exec("SELECT id,n FROM t ORDER BY id")[0]!.rows, [[1, 10], [2, 20]]);
});

test("STRICT affinity retains lossless conversions, NULL and ANY storage classes", () => {
  const db = new SqliteDatabase();
  db.exec(`CREATE TABLE t(i INTEGER, r REAL, t TEXT, b BLOB, a ANY) STRICT;
    INSERT INTO t VALUES('0042', '3.5', 42, x'31', '00042'),
      (4.0, 2, NULL, NULL, x'32'), (NULL, NULL, NULL, NULL, NULL)`);
  assert.deepEqual(db.exec("SELECT i, typeof(i), typeof(r), t, typeof(b), a, typeof(a) FROM t")[0]!.rows,
    [[42, "integer", "real", "42", "blob", "00042", "text"],
      [4, "integer", "real", null, "null", new Uint8Array([50]), "blob"],
      [null, "null", "null", null, "null", null, "null"]]);
  db.exec("CREATE TABLE ordinary(n INTEGER); INSERT INTO ordinary VALUES('wrong')");
  assert.deepEqual(db.exec("SELECT n FROM ordinary")[0]!.rows, [["wrong"]]);
});

test("STRICT validation rolls back earlier writes in a failed statement", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(n INTEGER) STRICT; INSERT INTO t VALUES(1)");
  assert.throws(() => db.exec("INSERT INTO t VALUES(2),('wrong')"), SqliteConstraintError);
  assert.deepEqual(db.exec("SELECT n FROM t")[0]!.rows, [[1]]);
  db.exec("INSERT INTO t VALUES(2)");
  assert.throws(() => db.exec("UPDATE t SET n=CASE WHEN n=1 THEN 10 ELSE 'wrong' END"), SqliteConstraintError);
  assert.deepEqual(db.exec("SELECT n FROM t")[0]!.rows, [[1], [2]]);
});

test("STRICT validation rejects invalid defaults, generated values and bulk imports", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE defaults(n INTEGER DEFAULT 'wrong') STRICT; CREATE TABLE generated(n TEXT, i INTEGER AS(n)) STRICT; CREATE TABLE imported(n INTEGER) STRICT");
  assert.throws(() => db.exec("INSERT INTO defaults DEFAULT VALUES"), SqliteConstraintError);
  assert.throws(() => db.exec("INSERT INTO generated(n) VALUES('wrong')"), SqliteConstraintError);
  assert.throws(() => db.bulkImportRows("imported", [["wrong"]]), SqliteConstraintError);
  for (const table of ["defaults", "generated", "imported"])
    assert.deepEqual(db.exec(`SELECT COUNT(*) FROM ${table}`)[0]!.rows, [[0]]);
});

test("STRICT validation rejects a NOT NULL replacement default before updating", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(n INTEGER NOT NULL DEFAULT 'wrong') STRICT; INSERT INTO t VALUES(1)");
  assert.throws(() => db.exec("UPDATE OR REPLACE t SET n=NULL"),
    new SqliteConstraintError("cannot store TEXT value in INTEGER column t.n"));
  assert.deepEqual(db.exec("SELECT n FROM t")[0]!.rows, [[1]]);
});
