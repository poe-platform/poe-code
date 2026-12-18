import assert from "node:assert/strict";
import test from "node:test";
import { SqliteDatabase } from "./engine.js";

for (const mode of ["memory", "delete"]) {
  test(`WAL requests preserve ${mode} journaling and committed data`, () => {
    const db = new SqliteDatabase();
    db.exec(`PRAGMA journal_mode=${mode}; CREATE TABLE entries(value); INSERT INTO entries VALUES('committed')`);
    for (const request of ["PRAGMA journal_mode=WAL", "PRAGMA main.journal_mode('wal')"]) {
      assert.deepEqual(db.exec(request)[0]!.rows, [[mode]]);
      assert.deepEqual(db.exec("PRAGMA journal_mode")[0]!.rows, [[mode]]);
    }
    db.exec("BEGIN; INSERT INTO entries VALUES('rolled back'); ROLLBACK");
    const reopened = new SqliteDatabase();
    reopened.loadFromBytes(db.serializeToBytes());
    assert.deepEqual(reopened.exec("SELECT value FROM entries")[0]!.rows, [["committed"]]);
  });
}
