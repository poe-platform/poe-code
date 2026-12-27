import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import init from "@sqlite.org/sqlite-wasm";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSqlite3Command, evalSyncSqlite3 } from "./index.js";
import { SqliteDatabase } from "./engine.js";
import cases from "./primary-key-desc-cases.json" with { type: "json" };

// Recorded official SQLite 3.51.0 outputs, including the table-level DESC alias.
for (const item of cases) {
  test(`primary key direction: ${item.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const args = ["-batch", "-json", ":memory:", item.sql];
    let stdout = "", stderr = "";
    try {
      const result = await createSqlite3Command().execute({
        command: "sqlite3", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, item.expected);
      assert.equal(evalSyncSqlite3(new Uint8Array(), args), item.expected.stdout);
    } finally { await fs.destroy(); }
  });
}

const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
const sqlite = await init({ wasmBinary } as Parameters<typeof init>[0]);

for (const definition of [
  "id INTEGER PRIMARY KEY DESC,value TEXT",
  "id INTEGER CONSTRAINT app_key PRIMARY KEY DESC,value TEXT",
  "id INT PRIMARY KEY DESC,value TEXT",
  "id INTEGER PRIMARY KEY,value TEXT",
  "id INTEGER PRIMARY KEY ASC,value TEXT",
  "id INTEGER,value TEXT,PRIMARY KEY(id ASC)",
  "id INTEGER,value TEXT,PRIMARY KEY(id DESC)"
]) {
  test(`primary key direction survives serialization: ${definition}`, () => {
    const native = new sqlite.oo1.DB();
    const safe = new SqliteDatabase();
    const setup = `CREATE TABLE t(${definition}); INSERT INTO t VALUES(7,'a'),(NULL,'b'); INSERT INTO t(value) VALUES('c');`;
    const query = "SELECT rowid AS internal_id,id AS app_id,value FROM t ORDER BY rowid";
    try {
      native.exec(setup);
      safe.exec(setup);
      const expected = native.selectArrays(query);
      const imported = new SqliteDatabase();
      imported.loadFromBytes(sqlite.capi.sqlite3_js_db_export(native));
      assert.deepEqual(imported.exec(query)[0]!.rows, expected);
      const bytes = safe.serializeToBytes();
      const reopened = new SqliteDatabase();
      reopened.loadFromBytes(bytes);
      assert.deepEqual(reopened.exec(query)[0]!.rows, expected);
      const pointer = sqlite.wasm.allocFromTypedArray(bytes);
      assert.equal(sqlite.capi.sqlite3_deserialize(native, "main", pointer, bytes.length, bytes.length,
        sqlite.capi.SQLITE_DESERIALIZE_FREEONCLOSE), 0);
      assert.deepEqual(native.selectArrays(query), expected);
      assert.deepEqual(native.selectArrays("PRAGMA integrity_check"), [["ok"]]);
      for (const sql of [
        "UPDATE t SET rowid=20 WHERE value='a'",
        "UPDATE t SET id=30 WHERE value='a'",
        "BEGIN; UPDATE t SET id=40 WHERE value='a'; ROLLBACK",
        "INSERT INTO t VALUES(NULL,'d')"
      ]) {
        native.exec(sql);
        reopened.exec(sql);
        assert.deepEqual(reopened.exec(query)[0]!.rows, native.selectArrays(query));
      }
    } finally { native.close(); }
  });
}

test("inline DESC keeps primary key uniqueness, nullability and hidden rowid names", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(id INTEGER PRIMARY KEY DESC,value); INSERT INTO t VALUES(7,'a'),(NULL,'b'),(NULL,'c')");
  assert.deepEqual(db.exec("SELECT rowid,id FROM t ORDER BY rowid")[0], {
    columns: ["rowid", "id"], rows: [[1, 7], [2, null], [3, null]]
  });
  assert.throws(() => db.exec("INSERT INTO t VALUES(7,'duplicate')"), /UNIQUE constraint failed: t.id/);
  assert.throws(() => db.exec("UPDATE t SET id=7 WHERE rowid=2"), /UNIQUE constraint failed: t.id/);
  assert.throws(() => db.exec("INSERT INTO t(rowid,id) VALUES(1,8)"), /UNIQUE constraint failed: t.rowid/);
  db.exec("CREATE TABLE required(id INTEGER PRIMARY KEY DESC NOT NULL)");
  assert.throws(() => db.exec("INSERT INTO required VALUES(NULL)"), /NOT NULL constraint failed: required.id/);
});

test("sync save and reopen preserve independent descending primary keys", () => {
  const files = new Map<string, Uint8Array>();
  const input = new TextEncoder().encode("CREATE TABLE t(id INTEGER PRIMARY KEY DESC); INSERT INTO t VALUES(7),(NULL); UPDATE t SET rowid=9 WHERE id=7;\n.save /saved.db\n");
  assert.equal(evalSyncSqlite3(input, [":memory:"], undefined, (path, bytes) => {
    files.set(path, bytes);
    return true;
  }), "");
  assert.equal(evalSyncSqlite3(new Uint8Array(), ["-json", "/saved.db",
    "UPDATE t SET id=NULL WHERE rowid=9; SELECT rowid AS internal_id,id AS app_id FROM t ORDER BY rowid;"],
    path => files.get(path), (path, bytes) => { files.set(path, bytes); return true; }),
  '[{"internal_id":2,"app_id":null},\n{"internal_id":9,"app_id":null}]\n');
});
