import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import test from "node:test";
import init from "@sqlite.org/sqlite-wasm";
import {SqliteDatabase} from "./engine.js";

const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
const sqlite = await init({wasmBinary} as Parameters<typeof init>[0]);

for (const foreignKeys of ["ON", "OFF"]) {
  for (const newName of ['renamed', 'new "parent']) test(`sqlite foreign key table rename: ${foreignKeys}, ${newName}`, () => {
    const quoted = `"${newName.replaceAll('"', '""')}"`;
    const setup = `PRAGMA foreign_keys=${foreignKeys};
      CREATE TABLE parent(id INTEGER PRIMARY KEY, region TEXT, ancestor INTEGER REFERENCES parent(id), UNIQUE(id,region));
      CREATE TABLE child(id REFERENCES PaReNt(id) ON UPDATE CASCADE ON DELETE CASCADE, note TEXT DEFAULT 'REFERENCES parent');
      CREATE TABLE composite(id,region,CONSTRAINT parent FOREIGN KEY(id,region) REFERENCES parent(id,region));
      CREATE TABLE implicit(id REFERENCES parent);
      CREATE TABLE other(id INTEGER PRIMARY KEY);
      CREATE TABLE unrelated(id REFERENCES other(id), "REFERENCES" TEXT DEFAULT 'parent');
      INSERT INTO parent VALUES(1,'west',NULL);`;
    const schema = "SELECT name,sql FROM sqlite_schema WHERE type='table' ORDER BY name";
    const db = new SqliteDatabase();
    db.exec(setup);
    const original = db.exec(schema);
    for (const transaction of ["BEGIN", "SAVEPOINT saved"]) {
      db.exec(`${transaction}; ALTER TABLE parent RENAME TO ${quoted}; ${transaction === "BEGIN" ? "ROLLBACK" : "ROLLBACK TO saved; RELEASE saved"}`);
      assert.deepEqual(db.exec(schema), original);
      assert.equal(db.exec("PRAGMA foreign_key_list(child)")[0]!.rows[0]![2], "PaReNt");
      db.exec("PRAGMA foreign_keys=ON; INSERT INTO child(id) VALUES(1); DELETE FROM child;");
      db.exec(`PRAGMA foreign_keys=${foreignKeys}`);
    }
    db.exec(`ALTER TABLE parent RENAME TO ${quoted}`);
    const native = new sqlite.oo1.DB();
    try {
      native.exec(`${setup} ALTER TABLE parent RENAME TO ${quoted}`);
      const expectedSchema = native.selectArrays(schema);
      for (const reload of [false, true]) {
        if (reload) db.loadFromBytes(db.serializeToBytes());
        assert.deepEqual(db.exec(schema)[0]!.rows, expectedSchema);
        for (const table of [quoted, "child", "composite", "implicit", "unrelated"]) {
          assert.deepEqual(db.exec(`PRAGMA foreign_key_list(${table})`)[0]!.rows, native.selectArrays(`PRAGMA foreign_key_list(${table})`));
        }
        db.exec(`PRAGMA foreign_keys=ON; INSERT INTO ${quoted} VALUES(2,'east',1); INSERT INTO child(id) VALUES(2); INSERT INTO composite VALUES(1,'west'); INSERT INTO implicit VALUES(1);`);
        for (const statement of ["INSERT INTO child(id) VALUES(99)", "INSERT INTO composite VALUES(1,'missing')", "INSERT INTO implicit VALUES(99)", `INSERT INTO ${quoted} VALUES(3,'north',99)`]) {
          assert.throws(() => db.exec(statement), /FOREIGN KEY constraint failed/);
        }
        db.exec(`UPDATE ${quoted} SET id=4 WHERE id=2`);
        assert.deepEqual(db.exec("SELECT id FROM child")[0]!.rows, [[4]]);
        db.exec(`DELETE FROM ${quoted} WHERE id=4`);
        assert.deepEqual(db.exec("SELECT id FROM child")[0]!.rows, []);
        const bytes = db.serializeToBytes();
        const pointer = sqlite.wasm.allocFromTypedArray(bytes);
        assert.equal(sqlite.capi.sqlite3_deserialize(native, "main", pointer, bytes.length, bytes.length,
          sqlite.capi.SQLITE_DESERIALIZE_FREEONCLOSE), 0);
        assert.deepEqual(native.selectArrays(schema), expectedSchema);
        assert.deepEqual(native.selectArrays("PRAGMA integrity_check"), [["ok"]]);
        assert.deepEqual(native.selectArrays("PRAGMA foreign_key_check"), []);
        native.exec("PRAGMA foreign_keys=ON; INSERT INTO child(id) VALUES(1)");
        assert.throws(() => native.exec("INSERT INTO child(id) VALUES(99)"), /FOREIGN KEY constraint failed/);
        db.exec("DELETE FROM composite; DELETE FROM implicit");
      }
    } finally {native.close();}
  });
}
