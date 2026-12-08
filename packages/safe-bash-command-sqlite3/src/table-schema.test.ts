import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {SqliteDatabase} from "./engine.js";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";

for (const sql of ["UPDATE temp.t SET v=9", "DELETE FROM temp.t", "INSERT INTO temp.t VALUES(9)", "DROP TABLE temp.t", "ALTER TABLE temp.t RENAME TO lost", "SELECT * FROM temp.t"]) {
  test(`missing qualified target preserves main: ${sql}`, () => {
    const db = new SqliteDatabase();
    db.exec("CREATE TABLE t(v); INSERT INTO t VALUES(1)");
    assert.throws(() => db.exec(sql), /no such table/);
    assert.deepEqual(db.exec("SELECT v FROM main.t")[0]!.rows, [[1]]);
  });
}

const collision = "CREATE TABLE t(v); INSERT INTO t VALUES(1); CREATE TEMP TABLE t(v); INSERT INTO temp.t VALUES(2); SELECT v FROM t; SELECT v FROM main.t; SELECT v FROM temp.t;";
test("sync command resolves temp before main", () => {
  assert.equal(evalSyncSqlite3(undefined, [":memory:", collision]), "2\n1\n2\n");
});
test("async command resolves temp before main", async () => {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
    fs: createMemoryFileSystem().fuse!, stdin: toByteSource(collision), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, "2\n1\n2\n", ""]);
});
test("qualified reads cannot expose temporary tables or parameter bindings", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TEMP TABLE t(v); CREATE TEMP TABLE sqlite_parameters(key,value); INSERT INTO sqlite_parameters VALUES('@x',42)");
  for (const name of ["t", "sqlite_parameters"]) assert.throws(() => db.exec(`SELECT * FROM main.${name}`), /no such table/);
});
test("schema identity survives writes, rollback, rename, drop and reopen", () => {
  const db = new SqliteDatabase();
  db.exec(collision);
  db.exec("UPDATE main.t SET v=3; UPDATE temp.t SET v=4; BEGIN; DELETE FROM main.t; DROP TABLE temp.t; ROLLBACK");
  assert.deepEqual(db.exec("SELECT * FROM main.t; SELECT * FROM temp.t").map(r => r.rows), [[[3]], [[4]]]);
  db.exec("ALTER TABLE temp.t RENAME TO renamed; CREATE TEMP TABLE t(v); DROP TABLE temp.t");
  assert.deepEqual(db.exec("SELECT * FROM main.t; SELECT * FROM temp.renamed").map(r => r.rows), [[[3]], [[4]]]);
  const reopened = new SqliteDatabase();
  reopened.loadFromBytes(db.serializeToBytes());
  assert.deepEqual(reopened.exec("SELECT * FROM t")[0]!.rows, [[3]]);
  assert.throws(() => reopened.exec("SELECT * FROM temp.renamed"), /no such table/);
});

test("indexes and triggers retain their table schema through shadowing and drop", () => {
  const db = new SqliteDatabase();
  db.exec(`CREATE TABLE t(v); CREATE TABLE log(v);
    CREATE UNIQUE INDEX ix ON t(v);
    CREATE TRIGGER tr AFTER INSERT ON t BEGIN INSERT INTO log VALUES(new.v); END;
    CREATE TEMP TABLE t(v); CREATE TEMP TABLE log(v);
    CREATE UNIQUE INDEX temp.ix ON t(v);
    CREATE TEMP TRIGGER tr AFTER INSERT ON temp.t BEGIN INSERT INTO log VALUES(new.v+10); END;
    INSERT INTO main.t VALUES(1); INSERT INTO temp.t VALUES(2);`);
  assert.deepEqual(db.exec("SELECT * FROM main.log; SELECT * FROM temp.log").map(r => r.rows), [[[1]], [[12]]]);
  assert.throws(() => db.exec("INSERT INTO main.t VALUES(1)"), /UNIQUE/);
  assert.throws(() => db.exec("INSERT INTO temp.t VALUES(2)"), /UNIQUE/);
  db.exec("DROP INDEX temp.ix; INSERT INTO temp.t VALUES(2); DROP TRIGGER temp.tr; INSERT INTO temp.t VALUES(3)");
  assert.deepEqual(db.exec("SELECT * FROM temp.log")[0]!.rows, [[12], [12]]);
  db.exec("DROP TABLE temp.t; INSERT INTO main.t VALUES(4)");
  assert.deepEqual(db.exec("SELECT * FROM main.log")[0]!.rows, [[1], [4]]);
  const reopened = new SqliteDatabase();
  reopened.loadFromBytes(db.serializeToBytes());
  assert.throws(() => reopened.exec("INSERT INTO main.t VALUES(1)"), /UNIQUE/);
  reopened.exec("INSERT INTO t VALUES(5)");
  assert.deepEqual(reopened.exec("SELECT * FROM log")[0]!.rows, [[1], [4], [5]]);
});

test("invalid qualified index and trigger drops leave main objects intact", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(v); CREATE UNIQUE INDEX ix ON t(v); CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END");
  for (const sql of ["DROP INDEX temp.ix", "DROP TRIGGER temp.tr", "CREATE INDEX temp.other ON t(v)", "CREATE TRIGGER temp.other AFTER INSERT ON temp.t BEGIN SELECT 1; END"]) {
    assert.throws(() => db.exec(sql), /no such/);
  }
  assert.deepEqual(db.exec("SELECT name FROM main.sqlite_schema ORDER BY name")[0]!.rows, [["ix"], ["t"], ["tr"]]);
});

test("dump saves main data and indexes while temporary names shadow them", () => {
  const sql = "CREATE TABLE t(v); INSERT INTO t VALUES(1); CREATE INDEX ix ON t(v); CREATE TEMP TABLE t(v); INSERT INTO temp.t VALUES(2); CREATE INDEX temp.ix ON t(v);\n.dump\n";
  const dump = evalSyncSqlite3(new TextEncoder().encode(sql), [":memory:"])!;
  assert.equal(evalSyncSqlite3(undefined, [":memory:", dump + "SELECT * FROM t; SELECT name FROM sqlite_schema WHERE type='index';"]), "1\nix\n");
});

test("renaming a temporary table leaves persistent view and trigger references intact", () => {
  const db = new SqliteDatabase();
  db.exec(`CREATE TABLE t(v); INSERT INTO t VALUES(1); CREATE VIEW report AS SELECT v FROM t;
    CREATE TABLE source(v); CREATE TRIGGER tr AFTER INSERT ON source BEGIN INSERT INTO t VALUES(new.v); END;
    CREATE TEMP TABLE t(v); INSERT INTO temp.t VALUES(2); ALTER TABLE temp.t RENAME TO renamed;
    INSERT INTO source VALUES(3);`);
  assert.deepEqual(db.exec("SELECT * FROM report; SELECT * FROM temp.renamed").map(r => r.rows), [[[1], [3]], [[2]]]);
});

test("main views and foreign key cascades stay in main when temp tables shadow their sources", () => {
  const db = new SqliteDatabase();
  db.exec(`PRAGMA foreign_keys=ON; CREATE TABLE parent(v PRIMARY KEY); CREATE TABLE child(v REFERENCES parent(v) ON DELETE CASCADE);
    INSERT INTO parent VALUES(1); INSERT INTO child VALUES(1); CREATE VIEW report AS SELECT v FROM child;
    CREATE TEMP TABLE parent(v); CREATE TEMP TABLE child(v); INSERT INTO temp.parent VALUES(2); INSERT INTO temp.child VALUES(2);`);
  assert.deepEqual(db.exec("SELECT * FROM report")[0]!.rows, [[1]]);
  db.exec("DELETE FROM main.parent");
  assert.deepEqual(db.exec("SELECT * FROM main.child; SELECT * FROM temp.child").map(r => r.rows), [[], [[2]]]);
});

test("sequence tables and IN table expressions preserve schema", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(v INTEGER PRIMARY KEY AUTOINCREMENT); INSERT INTO t VALUES(1); CREATE TEMP TABLE t(v INTEGER PRIMARY KEY AUTOINCREMENT); INSERT INTO temp.t VALUES(2)");
  assert.deepEqual(db.exec("SELECT * FROM main.sqlite_sequence; SELECT * FROM temp.sqlite_sequence").map(r => r.rows), [[["t", 1]], [["t", 2]]]);
  assert.deepEqual(db.exec("SELECT 1 IN main.t, 2 IN temp.t, 1 IN temp.t")[0]!.rows, [[1, 1, 0]]);
});

test("public command rejects missing temp targets and persists unchanged main data", async () => {
  const fs = createMemoryFileSystem();
  const run = async (sql: string) => {
    let stdout = "", stderr = "";
    const result = await createSqlite3Command().execute({
      command: "sqlite3", ...createCommandArguments(["/db"]), cwd: "/", env: {}, fs: fs.fuse!,
      stdin: toByteSource(sql), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    return {code: result.exitCode, stdout, stderr};
  };
  assert.equal((await run("CREATE TABLE t(v); INSERT INTO t VALUES(1);")).code, 0);
  for (const sql of ["UPDATE temp.t SET v=9;", "DROP TABLE temp.t;", "DELETE FROM temp.t;", "INSERT INTO temp.t VALUES(9);"]) {
    assert.deepEqual(await run(sql + "\nSELECT * FROM main.t;"), {code: 1, stdout: "1\n", stderr: "Error: no such table: temp.t\n"});
    assert.deepEqual(await run("SELECT * FROM main.t;"), {code: 0, stdout: "1\n", stderr: ""});
  }
  assert.deepEqual(await run(".parameter set @x 42\nSELECT * FROM main.sqlite_parameters;\nSELECT @x;\n"),
    {code: 1, stdout: "42\n", stderr: "Error: no such table: main.sqlite_parameters\n"});
  assert.deepEqual(await run("CREATE TEMP TABLE t(v); INSERT INTO temp.t VALUES(2); CREATE INDEX main.ix ON t(v);\n.dump\n"),
    {code: 0, stdout: 'PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\nCREATE TABLE t(v);\nINSERT INTO "t" VALUES(1);\nCREATE INDEX ix ON t(v);\nCOMMIT;\n', stderr: ""});
  assert.deepEqual(await run("SELECT * FROM t; SELECT name FROM sqlite_schema WHERE type='index';"), {code: 0, stdout: "1\nix\n", stderr: ""});
});

test("a trigger in temp can target main without losing its target after shadowing", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(v); CREATE TABLE log(v); CREATE TRIGGER temp.tr AFTER INSERT ON t BEGIN INSERT INTO log VALUES(new.v); END; CREATE TEMP TABLE t(v); INSERT INTO main.t VALUES(1); INSERT INTO temp.t VALUES(2)");
  assert.deepEqual(db.exec("SELECT * FROM log")[0]!.rows, [[1]]);
});
