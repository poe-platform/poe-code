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
  for (const reopen of [false, true]) test(`sqlite indexed rename ${oldSql} to ${newSql}, reopen=${reopen}`, () => {
    const setup = `CREATE TABLE ${oldSql}(n TEXT, other INTEGER);
      INSERT INTO ${oldSql} VALUES('first',1),('second',2);
      CREATE INDEX "ON" ON ${oldSql}(n);
      CREATE UNIQUE INDEX unique_n ON ${oldSql}(n);
      CREATE INDEX partial_n ON ${oldSql}(other) WHERE other > 1;`;
    const db = new SqliteDatabase();
    db.exec(setup);
    if (reopen) db.loadFromBytes(db.serializeToBytes());
    const schemaQuery = "SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY name";
    const originalSchema = db.exec(schemaQuery);
    for (const [begin, rollback] of [["BEGIN", "ROLLBACK"], ["SAVEPOINT saved", "ROLLBACK TO saved; RELEASE saved"]]) {
      db.exec(`${begin}; ALTER TABLE ${oldSql} RENAME TO ${newSql}; ${rollback}`);
      assert.deepEqual(db.exec(schemaQuery), originalSchema);
    }
    db.exec(`ALTER TABLE ${oldSql} RENAME TO ${newSql}`);
    const native = new sqlite.oo1.DB();
    try {
      native.exec(`${setup} ALTER TABLE ${oldSql} RENAME TO ${newSql};`);
      const expectedSchema = native.selectArrays(schemaQuery);
      for (const reload of [false, true]) {
        const bytes = db.serializeToBytes();
        if (reload) db.loadFromBytes(bytes);
        const pointer = sqlite.wasm.allocFromTypedArray(bytes);
        assert.equal(sqlite.capi.sqlite3_deserialize(native, "main", pointer, bytes.length, bytes.length,
          sqlite.capi.SQLITE_DESERIALIZE_FREEONCLOSE), 0);
        assert.deepEqual(native.selectArrays("PRAGMA integrity_check"), [["ok"]]);
        assert.deepEqual(native.selectArrays(schemaQuery), expectedSchema);
        assert.deepEqual(db.exec(schemaQuery)[0]!.rows, expectedSchema);
        for (const index of ["ON", "unique_n", "partial_n"]) {
          assert.deepEqual(native.selectArrays(`SELECT n,other FROM ${newSql} INDEXED BY "${index}" WHERE other > 1`), [["second", 2]]);
        }
        assert.throws(() => db.exec(`INSERT INTO ${newSql} VALUES('first',3)`), /UNIQUE constraint failed/);
      }
    } finally {native.close();}
  });
}
