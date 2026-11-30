import assert from "node:assert/strict";
import test from "node:test";
import { SqliteDatabase } from "./engine.js";
import { evalSyncSqlite3 } from "./index.js";
import cases from "./empty-where-cases.json" with { type: "json" };

const setup = "CREATE TABLE t(n); INSERT INTO t VALUES(7); CREATE TABLE e(n);";

for (const sql of cases) {
  test(`engine rejects empty WHERE before subsequent writes: ${sql}`, () => {
    const db = new SqliteDatabase();
    db.exec(setup);
    assert.throws(() => db.exec(`${sql} INSERT INTO t VALUES(9);`), /syntax error|incomplete input/);
    assert.deepEqual(db.exec("SELECT n FROM t;").at(-1)?.rows, [[7]]);
  });

  test(`sync rejects empty WHERE with -bail: ${sql}`, () => {
    const files = new Map<string, Uint8Array>();
    const read = (path: string) => files.get(path);
    const write = (path: string, bytes: Uint8Array) => { files.set(path, bytes); return true; };
    assert.equal(evalSyncSqlite3(undefined, ["/test.db", setup], read, write), "");
    assert.equal(evalSyncSqlite3(new TextEncoder().encode(`${sql}\nINSERT INTO t VALUES(9);`),
      ["-bail", "/test.db"], read, write), undefined);
    assert.equal(evalSyncSqlite3(undefined, ["/test.db", "SELECT n FROM t;"], read, write), "7\n");
  });
}

test("engine and sync preserve omitted WHERE and quoted WHERE text", () => {
  const sql = "SELECT 'WHERE'; SELECT 'inside WHERE text' FROM t; SELECT n FROM t;";
  const db = new SqliteDatabase();
  db.exec(setup);
  assert.deepEqual(db.exec(sql).map(result => result.rows), [[["WHERE"]], [["inside WHERE text"]], [[7]]]);
  assert.equal(evalSyncSqlite3(undefined, [":memory:", setup + sql]), "WHERE\ninside WHERE text\n7\n");
});
