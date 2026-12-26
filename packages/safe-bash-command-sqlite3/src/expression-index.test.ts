import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { SqliteDatabase } from "./engine.js";
import { createSqlite3Command, evalSyncSqlite3 } from "./index.js";

// Results recorded from SQLite 3.45.1, including successful CREATE statements.
for (const [term, value, predicate, expected] of [
  ["lower(v)", "'Ada'", "lower(v)='ada'", "Ada\n"],
  ["v+1", "41", "v+1=42", "41\n"],
]) {
  const sql = `CREATE TABLE t(v); INSERT INTO t VALUES(${value}); CREATE INDEX idx ON t(${term}); SELECT v FROM t WHERE ${predicate};`;
  test(`synchronous expression index: ${term}`, () => {
    assert.equal(evalSyncSqlite3(new TextEncoder().encode(sql), [":memory:"]), expected);
  });
  for (const mode of ["arguments", "fragmented stdin"]) {
    test(`${mode} expression index: ${term}`, async () => {
      let stdout = "", stderr = "";
      const result = await createSqlite3Command().execute({
        command: "sqlite3", ...createCommandArguments(mode === "arguments" ? [":memory:", sql] : [":memory:"]),
        cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          if (mode === "fragmented stdin") {
            const bytes = new TextEncoder().encode(sql);
            for (let i = 0; i < bytes.length; i += 3) yield bytes.subarray(i, i + 3);
          }
        } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(stdout, expected);
    });
  }
}

test("unique expression indexes reject evaluated duplicates on insert and update, including after reopen", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(v); CREATE UNIQUE INDEX idx ON t(lower(v)); INSERT INTO t VALUES('Ada'),(NULL),(NULL)");
  for (const reopen of [false, true]) {
    if (reopen) db.loadFromBytes(db.serializeToBytes());
    assert.throws(() => db.exec("INSERT INTO t VALUES('ADA')"), /UNIQUE constraint failed: index 'idx'/);
    assert.throws(() => db.exec("UPDATE t SET v='ADA' WHERE v IS NULL"), /UNIQUE constraint failed: index 'idx'/);
    assert.deepEqual(db.exec("SELECT v FROM t ORDER BY rowid")[0]!.rows, [["Ada"], [null], [null]]);
  }
});

test("unique expression indexes validate existing rows before publishing the index", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(v); INSERT INTO t VALUES('Ada'),('ADA')");
  assert.throws(() => db.exec("CREATE UNIQUE INDEX idx ON t(lower(v))"), /UNIQUE constraint failed: index 'idx'/);
  assert.equal(db.indexes.has("idx"), false);
  db.exec("CREATE INDEX idx ON t(lower(v))");
});

test("mixed expression keys use all terms, collation and NULL semantics beyond the fast-index threshold", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(group_id,v); CREATE UNIQUE INDEX idx ON t(group_id, substr(v,1,3) COLLATE NOCASE DESC)");
  for (let i = 0; i < 40; i++) db.exec(`INSERT INTO t VALUES(${i},'Ada')`);
  assert.throws(() => db.exec("INSERT INTO t VALUES(39,'ADA!')"), /UNIQUE constraint failed: index 'idx'/);
  db.exec("INSERT INTO t VALUES(39,'Bob'),(39,NULL),(39,NULL),(NULL,'Ada'),(NULL,'ADA')");
  assert.deepEqual(db.exec("PRAGMA index_info(idx)")[0]!.rows, [[0, 0, "group_id"], [1, -2, null]]);
  db.exec("BEGIN; DROP INDEX idx; ROLLBACK");
  assert.throws(() => db.exec("INSERT INTO t VALUES(39,'ADA')"), /UNIQUE/);
  db.exec("DROP INDEX idx; INSERT INTO t VALUES(39,'ADA')");
});

test("expression indexes validate references even when the table is empty", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(v)");
  assert.throws(() => db.exec("CREATE INDEX idx ON t(lower(missing))"), /no such column/);
  assert.throws(() => db.exec("CREATE INDEX idx ON t(v+1 COLLATE missing)"), /no such collation/);
  assert.equal(db.indexes.size, 0);
});

for (const withoutRowid of [false, true]) {
  test(`mixed expression indexes retain schema and evaluated keys after reopening (WITHOUT ROWID=${withoutRowid})`, () => {
    const db = new SqliteDatabase();
    const indexSql = "CREATE UNIQUE INDEX idx ON t(group_id, lower(v) DESC, n+1)";
    db.exec(`CREATE TABLE t(id INTEGER PRIMARY KEY, group_id, v, n) ${withoutRowid ? "WITHOUT ROWID" : ""};
      INSERT INTO t VALUES(1,1,'Ada',41),(2,2,'ADA',41),(3,1,'Bob',5); ${indexSql}`);
    db.loadFromBytes(db.serializeToBytes());
    assert.deepEqual(db.exec("SELECT sql FROM sqlite_schema WHERE name='idx'")[0]!.rows, [[indexSql]]);
    assert.deepEqual(db.exec("PRAGMA index_info(idx)")[0]!.rows, [[0,1,"group_id"],[1,-2,null],[2,-2,null]]);
    assert.deepEqual(db.exec("SELECT v FROM t WHERE group_id=1 AND lower(v)='ada' AND n+1=42")[0]!.rows, [["Ada"]]);
    assert.throws(() => db.exec("INSERT INTO t VALUES(4,1,'ADA',41)"), /UNIQUE constraint failed: index 'idx'/);
    db.exec("INSERT INTO t VALUES(4,1,'ADA',42)");
  });
}

for (const term of ["(SELECT v FROM t)", "v+?", "random()", "sum(v)", "row_number() OVER ()", "rowid", "t.v"]) {
  test(`index expressions reject unsupported schema dependencies: ${term}`, () => {
    const db = new SqliteDatabase();
    db.exec("CREATE TABLE t(v)");
    assert.throws(() => db.exec(`CREATE INDEX idx ON t(${term})`));
    assert.equal(db.indexes.size, 0);
  });
}

test("ordinary single-quoted column indexes keep column uniqueness and metadata", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(v TEXT COLLATE NOCASE); CREATE UNIQUE INDEX idx ON t('v'); INSERT INTO t VALUES('Ada'),('Bob')");
  assert.throws(() => db.exec("INSERT INTO t VALUES('ADA')"), /UNIQUE constraint failed: t.v/);
  assert.deepEqual(db.exec("PRAGMA index_info(idx)")[0]!.rows, [[0,0,"v"]]);
});
