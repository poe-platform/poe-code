import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { SqliteDatabase } from "./engine.js";
import { createSqlite3Command } from "./index.js";

const schemas = [
  "CREATE TABLE t(code TEXT UNIQUE, region TEXT)",
  "CREATE TABLE t(code TEXT, region TEXT, UNIQUE(code))",
  "CREATE TABLE t(code TEXT, region TEXT, UNIQUE(region, code DESC))",
  "CREATE TABLE t(code TEXT COLLATE NOCASE, region TEXT, CONSTRAINT code UNIQUE(CoDe DESC, region))",
  "CREATE TABLE t(code TEXT PRIMARY KEY, region TEXT)",
  "CREATE TABLE t(code TEXT, region TEXT, PRIMARY KEY(region, code)) WITHOUT ROWID",
  "CREATE TABLE t(code TEXT, region TEXT PRIMARY KEY, UNIQUE(code)) WITHOUT ROWID",
];

for (const schema of schemas) {
  for (const reopenBeforeRename of [false, true]) {
    test(`column rename preserves implicit indexes: ${schema}, reopen=${reopenBeforeRename}`, () => {
      const db = new SqliteDatabase();
      db.exec(`${schema}; INSERT INTO t VALUES('A', 'west')`);
      if (reopenBeforeRename) db.loadFromBytes(db.serializeToBytes());
      db.exec('ALTER TABLE t RENAME COLUMN CoDe TO "new code"');
      const bytes = db.serializeToBytes();
      for (const reopen of [false, true]) {
        if (reopen) db.loadFromBytes(bytes);
        assert.deepEqual(db.exec('SELECT "new code", region FROM t')[0]!.rows, [["A", "west"]]);
        assert.equal(db.exec("PRAGMA table_info(t)")[0]!.rows[0]![1], "new code");
        assert.throws(() => db.exec("INSERT INTO t VALUES('A', 'west')"), /UNIQUE constraint failed/);
        db.exec("INSERT INTO t VALUES('B', 'east')");
      }
    });
  }
}

test("column rename changes constraint keys without changing names, literals or collations", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE code(note TEXT DEFAULT 'code', code TEXT, region TEXT, CONSTRAINT code UNIQUE(code COLLATE BINARY DESC, region)); INSERT INTO code(code, region) VALUES('A', 'west')");
  db.exec('ALTER TABLE code RENAME COLUMN code TO "new code"');
  assert.equal(db.exec("SELECT sql FROM sqlite_schema WHERE name='code'")[0]!.rows[0]![0],
    'CREATE TABLE code(note TEXT DEFAULT \'code\', "new code" TEXT, region TEXT, CONSTRAINT code UNIQUE("new code" COLLATE BINARY DESC, region))');
  db.loadFromBytes(db.serializeToBytes());
  assert.deepEqual(db.exec('SELECT note, "new code", region FROM code')[0]!.rows, [["code", "A", "west"]]);
  assert.throws(() => db.exec("INSERT INTO code VALUES('other', 'A', 'west')"), /UNIQUE constraint failed/);
  db.exec("INSERT INTO code VALUES('other', 'A', 'east')");
});

test("rolling back a column rename restores implicit constraint keys", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(code TEXT, region TEXT, UNIQUE(code, region)); INSERT INTO t VALUES('A', 'west')");
  for (const begin of ["BEGIN", "SAVEPOINT saved"]) {
    db.exec(`${begin}; ALTER TABLE t RENAME COLUMN code TO renamed; ${begin === "BEGIN" ? "ROLLBACK" : "ROLLBACK TO saved; RELEASE saved"}`);
    db.loadFromBytes(db.serializeToBytes());
    assert.deepEqual(db.exec("SELECT code, region FROM t")[0]!.rows, [["A", "west"]]);
    assert.throws(() => db.exec("INSERT INTO t VALUES('A', 'west')"), /UNIQUE constraint failed/);
  }
  db.exec("ALTER TABLE t RENAME COLUMN code TO renamed");
  db.loadFromBytes(db.serializeToBytes());
  assert.throws(() => db.exec("INSERT INTO t VALUES('A', 'west')"), /UNIQUE constraint failed/);
});

for (const schema of schemas.slice(0, 3)) {
  test(`sqlite3 saves and reopens a renamed unique column: ${schema}`, async () => {
    const fs = createMemoryFuseFileSystem();
    async function run(sql: string) {
      let stdout = "", stderr = "";
      const result = await createSqlite3Command().execute({
        command: "sqlite3", ...createCommandArguments(["/rename.db", sql]),
        cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      return { code: result.exitCode, stdout, stderr };
    }
    assert.deepEqual(await run(`${schema}; INSERT INTO t VALUES('A', 'west')`), { code: 0, stdout: "", stderr: "" });
    assert.deepEqual(await run("ALTER TABLE t RENAME COLUMN code TO renamed"), { code: 0, stdout: "", stderr: "" });
    assert.deepEqual(await run("SELECT renamed, region FROM t; PRAGMA table_info(t); PRAGMA integrity_check"), {
      code: 0, stdout: "A|west\n0|renamed|TEXT|0||0\n1|region|TEXT|0||0\nok\n", stderr: "",
    });
    const duplicate = await run("INSERT INTO t VALUES('A', 'west')");
    assert.equal(duplicate.code, 19);
    assert.match(duplicate.stderr, /UNIQUE constraint failed/);
    assert.deepEqual(await run("SELECT renamed, region FROM t"), { code: 0, stdout: "A|west\n", stderr: "" });
  });
}
