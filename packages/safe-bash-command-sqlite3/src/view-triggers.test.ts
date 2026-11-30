import assert from "node:assert/strict";
import test from "node:test";
import {evalSyncSqlite3} from "./index.js";
import {SqliteDatabase} from "./engine.js";
import cases from "./view-trigger-cases.json" with {type: "json"};

// Expected results captured from native SQLite.
for (const item of cases) test(`view triggers: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});

for (const trigger of ["", "CREATE TRIGGER vi INSTEAD OF INSERT ON v BEGIN INSERT INTO t VALUES(new.n); END;"]) {
  for (const sql of ["UPDATE v SET n=2", "DELETE FROM v", ...(trigger ? [] : ["INSERT INTO v VALUES(2)"])]) {
    test(`view rejects unmatched operation: ${trigger} ${sql}`, () => {
      const db = new SqliteDatabase();
      db.exec("CREATE TABLE t(n); CREATE VIEW v AS SELECT n FROM t;" + trigger);
      assert.throws(() => db.exec(sql), /cannot modify v because it is a view/);
    });
  }
}

for (const action of ["ABORT", "ROLLBACK"]) test(`view trigger ${action} restores writes`, () => {
  const db = new SqliteDatabase();
  db.exec(`CREATE TABLE t(n); INSERT INTO t VALUES(9); CREATE VIEW v AS SELECT n FROM t;
    CREATE TRIGGER vi INSTEAD OF INSERT ON v BEGIN INSERT INTO t VALUES(new.n);
    SELECT CASE WHEN new.n=2 THEN RAISE(${action},'stop') END; END;
    BEGIN; INSERT INTO t VALUES(8);`);
  assert.throws(() => db.exec("INSERT INTO v VALUES(1),(2),(3)"), /stop/);
  assert.deepEqual(db.exec("SELECT n FROM t ORDER BY n")[0]!.rows, action === "ABORT" ? [[8],[9]] : [[9]]);
});
