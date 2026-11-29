import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import test from "node:test";
import init from "@sqlite.org/sqlite-wasm";
import {SqliteDatabase} from "./engine.js";

const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
const sqlite = await init({wasmBinary} as Parameters<typeof init>[0]);

for (const [oldName, newName] of [["original", "renamed"], ["old table", "new table"], ['a"b', 'n"ew']]) {
  const oldSql = `"${oldName!.replaceAll('"', '""')}"`;
  const newSql = `"${newName!.replaceAll('"', '""')}"`;
  for (const reopen of [false, true]) test(`sqlite trigger owner rename ${oldSql} to ${newSql}, reopen=${reopen}`, () => {
    const setup = `CREATE TABLE ${oldSql}(n INTEGER);
      CREATE TABLE audit(event TEXT,n INTEGER);
      CREATE TABLE other(n INTEGER);
      CREATE TRIGGER "ON" AFTER INSERT ON ${oldSql} WHEN NEW.n > 0 BEGIN INSERT INTO audit VALUES('insert',NEW.n); END;
      CREATE TRIGGER upd AFTER UPDATE ON ${oldSql} BEGIN INSERT INTO audit VALUES('update',NEW.n); END;
      CREATE TRIGGER del AFTER DELETE ON ${oldSql} BEGIN INSERT INTO audit VALUES('delete',OLD.n); END;
      CREATE TRIGGER unrelated AFTER INSERT ON other BEGIN INSERT INTO audit VALUES('other',NEW.n); END;`;
    const schemaQuery = "SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY name";
    const db = new SqliteDatabase();
    db.exec(setup);
    if (reopen) db.loadFromBytes(db.serializeToBytes());
    const originalSchema = db.exec(schemaQuery);
    for (const [begin, rollback] of [["BEGIN", "ROLLBACK"], ["SAVEPOINT saved", "ROLLBACK TO saved; RELEASE saved"]]) {
      db.exec(`${begin}; ALTER TABLE ${oldSql} RENAME TO ${newSql}; ${rollback}`);
      assert.deepEqual(db.exec(schemaQuery), originalSchema);
      db.exec(`INSERT INTO ${oldSql} VALUES(3); DELETE FROM ${oldSql}; DELETE FROM audit;`);
    }
    db.exec(`ALTER TABLE ${oldSql} RENAME TO ${newSql}`);
    const native = new sqlite.oo1.DB();
    try {
      native.exec(`${setup} ALTER TABLE ${oldSql} RENAME TO ${newSql};`);
      const expectedSchema = native.selectArrays(schemaQuery);
      assert.deepEqual(db.exec(schemaQuery)[0]!.rows, expectedSchema);
      for (const reload of [false, true]) {
        if (reload) db.loadFromBytes(db.serializeToBytes());
        const mutation = `INSERT INTO ${newSql} VALUES(-1),(7); UPDATE ${newSql} SET n=8 WHERE n=7; DELETE FROM ${newSql}; INSERT INTO other VALUES(9);`;
        db.exec(mutation);
        native.exec(mutation);
        const expectedRows = native.selectArrays("SELECT event,n FROM audit ORDER BY event,n");
        assert.deepEqual(db.exec("SELECT event,n FROM audit ORDER BY event,n")[0]!.rows, expectedRows);
        const bytes = db.serializeToBytes();
        const pointer = sqlite.wasm.allocFromTypedArray(bytes);
        assert.equal(sqlite.capi.sqlite3_deserialize(native, "main", pointer, bytes.length, bytes.length,
          sqlite.capi.SQLITE_DESERIALIZE_FREEONCLOSE), 0);
        assert.deepEqual(native.selectArrays("PRAGMA integrity_check"), [["ok"]]);
        assert.deepEqual(native.selectArrays(schemaQuery), expectedSchema);
        native.exec(`INSERT INTO ${newSql} VALUES(10)`);
        assert.deepEqual(native.selectArrays("SELECT n FROM audit WHERE event='insert' AND n=10"), [[10]]);
        native.exec(`DELETE FROM ${newSql}; DELETE FROM audit; DELETE FROM other;`);
        db.exec("DELETE FROM audit; DELETE FROM other;");
      }
    } finally {native.close();}
  });
}
