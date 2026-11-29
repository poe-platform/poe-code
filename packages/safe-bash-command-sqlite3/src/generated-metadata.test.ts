import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import test from "node:test";
import init from "@sqlite.org/sqlite-wasm";
import {SqliteDatabase} from "./engine.js";

const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
const sqlite = await init({wasmBinary} as Parameters<typeof init>[0]);

for (const [type, expression, first, next] of [
  ["TEXT COLLATE NOCASE", "n IS NOT DISTINCT FROM 'ADA'", "'Ada'", "'other'"],
  ["TEXT COLLATE RTRIM", "n IS NOT DISTINCT FROM 'a'", "'a '", "'b'"],
  ["TEXT", "n IS NOT DISTINCT FROM 1", "'1'", "'01'"],
  ["INTEGER", "n IS NOT DISTINCT FROM '01'", "1", "2"],
  ["", "n IS NOT DISTINCT FROM 1", "'1'", "1"],
]) for (const storage of ["VIRTUAL", "STORED"]) test(`sqlite generated metadata: ${type}, ${storage}`, () => {
  const db = new SqliteDatabase();
  const native = new sqlite.oo1.DB();
  const query = "SELECT n,flag,typeof(flag) FROM t";
  try {
    const setup = `CREATE TABLE t(n ${type},flag INTEGER GENERATED ALWAYS AS (${expression}) ${storage}); INSERT INTO t(n) VALUES(${first});`;
    db.exec(setup);
    native.exec(setup);
    assert.deepEqual(db.exec(query)[0]!.rows, native.selectArrays(query));
    for (const value of [next, first]) {
      db.loadFromBytes(db.serializeToBytes());
      const sql = `UPDATE t SET n=${value};`;
      db.exec(sql);
      native.exec(sql);
      const expected = native.selectArrays(query);
      assert.deepEqual(db.exec(query)[0]!.rows, expected);
      const bytes = db.serializeToBytes();
      const pointer = sqlite.wasm.allocFromTypedArray(bytes);
      assert.equal(sqlite.capi.sqlite3_deserialize(native, "main", pointer, bytes.length, bytes.length,
        sqlite.capi.SQLITE_DESERIALIZE_FREEONCLOSE), 0);
      assert.deepEqual(native.selectArrays(query), expected);
      assert.deepEqual(native.selectArrays("PRAGMA integrity_check"), [["ok"]]);
    }
  } finally {native.close();}
});
