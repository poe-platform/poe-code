import assert from "node:assert/strict";
import test from "node:test";
import { SqliteDatabase } from "./engine.js";

for (const [statement, remaining] of [
  ["INSERT INTO t VALUES(4),(5)", 5],
  ["UPDATE t SET x=x+10 WHERE x<3", 3],
  ["DELETE FROM t WHERE x<3", 1]
] as const) {
  test(`RETURNING observes previous change counters: ${statement}`, () => {
    const db = new SqliteDatabase();
    db.exec("CREATE TABLE t(x); INSERT INTO t VALUES(1),(2),(3)");
    assert.deepEqual(db.exec(`${statement} RETURNING changes(),total_changes()`)[0]!.rows,
      [[3, 3], [3, 3]]);
    assert.deepEqual(db.exec("SELECT changes(),total_changes(),count(*) FROM t")[0]!.rows,
      [[2, 5, remaining]]);
  });

  test(`RETURNING expression errors roll back rows but retain connection history: ${statement}`, () => {
    const db = new SqliteDatabase();
    db.exec("CREATE TABLE t(x); INSERT INTO t VALUES(1),(2),(3)");
    assert.throws(() => db.exec(`${statement} RETURNING changes(),total_changes(),abs(-9223372036854775808)`),
      { message: "stepping, integer overflow" });
    assert.deepEqual(db.exec("SELECT x FROM t ORDER BY x")[0]!.rows, [[1], [2], [3]]);
    assert.deepEqual(db.exec("SELECT changes(),total_changes(),last_insert_rowid()")[0]!.rows,
      [[0, 3, statement.startsWith("INSERT") ? 4 : 3]]);
  });
}

for (const statement of [
  "INSERT INTO t SELECT 4 WHERE 0",
  "UPDATE t SET x=4 WHERE 0",
  "DELETE FROM t WHERE 0"
]) {
  test(`empty RETURNING resets changes without increasing total_changes: ${statement}`, () => {
    const db = new SqliteDatabase();
    db.exec("CREATE TABLE t(x); INSERT INTO t VALUES(1),(2),(3)");
    assert.deepEqual(db.exec(`${statement} RETURNING changes(),total_changes()`)[0]!.rows, []);
    assert.deepEqual(db.exec("SELECT changes(),total_changes(),last_insert_rowid()")[0]!.rows,
      [[0, 3, 3]]);
  });
}

test("RETURNING sees the inserted rowid before change counters advance", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(id INTEGER PRIMARY KEY)");
  assert.deepEqual(db.exec("INSERT INTO t VALUES(42) RETURNING id,last_insert_rowid(),changes(),total_changes()")[0]!.rows,
    [[42, 42, 0, 0]]);
  assert.deepEqual(db.exec("SELECT last_insert_rowid(),changes(),total_changes()")[0]!.rows,
    [[42, 1, 1]]);
});
