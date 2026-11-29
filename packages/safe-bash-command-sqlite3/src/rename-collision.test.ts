import assert from "node:assert/strict";
import test from "node:test";
import {SqliteDatabase} from "./engine.js";

const collisions = [
  ["table", "CREATE TABLE destination(n); INSERT INTO destination VALUES(99);", "destination"],
  ["case-insensitive table", "CREATE TABLE Destination(n); INSERT INTO Destination VALUES(99);", "destination"],
  ["same table", "", "source"],
  ["case-only rename", "", "SOURCE"],
  ["index", "CREATE INDEX Destination ON source(n);", "destination"],
  ["view", "CREATE VIEW Destination AS SELECT n FROM source;", "destination"],
] as const;

for (const [name, setup, target] of collisions) {
  for (const reopen of [false, true]) {
    test(`sqlite rename rejects ${name} without changing data${reopen ? " after reopen" : ""}`, () => {
      let db = new SqliteDatabase();
      db.exec(`CREATE TABLE source(n); INSERT INTO source VALUES(14); ${setup}`);
      if (reopen) {
        const bytes = db.serializeToBytes();
        db = new SqliteDatabase();
        db.loadFromBytes(bytes);
      }
      for (const begin of ["", "BEGIN", "SAVEPOINT saved"]) {
        if (begin) db.exec(begin);
        const before = db.serializeToBytes();
        const schema = db.exec("SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name");
        assert.throws(() => db.exec(`ALTER TABLE source RENAME TO ${target}`), {
          message: `in prepare, there is already another table or index with this name: ${target}`,
        });
        assert.deepEqual(db.exec("SELECT * FROM source")[0]!.rows, [[14]]);
        assert.deepEqual(db.exec("SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name"), schema);
        assert.deepEqual(db.serializeToBytes(), before);
        if (name.includes("table") && target === "destination") {
          assert.deepEqual(db.exec("SELECT * FROM destination")[0]!.rows, [[99]]);
        }
        if (begin === "BEGIN") db.exec("ROLLBACK");
        if (begin.startsWith("SAVEPOINT")) db.exec("ROLLBACK TO saved; RELEASE saved");
      }
    });
  }
}

test("sqlite rename permits a trigger with the destination name", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE source(n); INSERT INTO source VALUES(14); CREATE TRIGGER destination AFTER INSERT ON source BEGIN SELECT 1; END;");
  db.exec("ALTER TABLE source RENAME TO destination");
  assert.deepEqual(db.exec("SELECT * FROM destination")[0]!.rows, [[14]]);
});
