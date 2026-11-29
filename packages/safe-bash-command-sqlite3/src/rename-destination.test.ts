import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import test from "node:test";
import init from "@sqlite.org/sqlite-wasm";
import {SqliteDatabase} from "./engine.js";
import {evalSyncSqlite3} from "./index.js";

const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
const sqlite = await init({wasmBinary} as Parameters<typeof init>[0]);
const setup = "CREATE TABLE source(n); INSERT INTO source VALUES(7);";
const schemaQuery = "SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY name";

for (const destination of ['"new ""table"', '`new ``table`', '[new "table]', "'new ''table'"]) {
  test(`sqlite table rename decodes ${destination} before saving`, () => {
    const sql = `${setup} ALTER TABLE source RENAME TO ${destination};`;
    const db = new SqliteDatabase();
    const native = new sqlite.oo1.DB();
    try {
      native.exec(sql);
      db.exec(sql);
      const expected = native.selectArrays(schemaQuery);
      const declaration = expected[0]![3] as string;
      assert.equal(evalSyncSqlite3(new TextEncoder().encode(`${sql}\n.schema\n`), [":memory:"]),
        `${declaration.replace("CREATE TABLE ", "CREATE TABLE IF NOT EXISTS ")};\n`);
      const view = `CREATE VIEW report AS SELECT n FROM ${destination};`;
      native.exec(view);
      db.exec(view);
      for (const reopen of [false, true]) {
        if (reopen) db.loadFromBytes(db.serializeToBytes());
        assert.deepEqual(db.exec(schemaQuery)[0]!.rows, native.selectArrays(schemaQuery));
        assert.deepEqual(db.exec("SELECT n FROM report")[0]!.rows, [[7]]);
        const bytes = db.serializeToBytes();
        const pointer = sqlite.wasm.allocFromTypedArray(bytes);
        assert.equal(sqlite.capi.sqlite3_deserialize(native, "main", pointer, bytes.length, bytes.length,
          sqlite.capi.SQLITE_DESERIALIZE_FREEONCLOSE), 0);
        assert.deepEqual(native.selectArrays("PRAGMA integrity_check"), [["ok"]]);
        assert.deepEqual(native.selectArrays("SELECT n FROM report"), [[7]]);
      }
    } finally {native.close();}
  });
}

for (const destination of ['"new ""table" extra', '`new ``table` extra', '[new table] extra', 'renamed extra', 'renamed.other']) {
  test(`sqlite table rename rejects trailing tokens: ${destination}`, () => {
    const db = new SqliteDatabase();
    const native = new sqlite.oo1.DB();
    try {
      native.exec(setup);
      db.exec(setup);
      const before = db.exec(schemaQuery);
      const sql = `ALTER TABLE source RENAME TO ${destination}`;
      assert.throws(() => native.exec(sql));
      assert.throws(() => db.exec(sql), /syntax error/);
      db.loadFromBytes(db.serializeToBytes());
      assert.deepEqual(db.exec(schemaQuery), before);
      assert.deepEqual(db.exec("SELECT n FROM source")[0]!.rows, [[7]]);
    } finally {native.close();}
  });
}
