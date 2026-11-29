import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import init from "@sqlite.org/sqlite-wasm";
import {SqliteDatabase, splitSqlStatements} from "./engine.js";
import cases from "./rename-reference-cases.json" with {type: "json"};

const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
const sqlite = await init({wasmBinary} as Parameters<typeof init>[0]);

for (const c of cases) test(`sqlite rename table references: ${c.name}`, () => {
  const db = new SqliteDatabase();
  db.exec(c.setup);
  db.exec(c.rename);
  const rows = db.exec(c.query)[0]!.rows;
  assert.equal(rows.map(row => row.join("|") + "\n").join(""), c.expected[1]);
  const output = (query: string) => db.exec(query).flatMap(result => result.rows).map(row => row.join("|") + "\n").join("");
  assert.equal(output(c.action), c.expectedAction);
  const bytes = db.serializeToBytes();
  db.loadFromBytes(bytes);
  assert.equal(output(c.check), c.expectedAction);
  const native = new sqlite.oo1.DB();
  try {
    const pointer = sqlite.wasm.allocFromTypedArray(bytes);
    assert.equal(sqlite.capi.sqlite3_deserialize(native, "main", pointer, bytes.length, bytes.length,
      sqlite.capi.SQLITE_DESERIALIZE_FREEONCLOSE), 0);
    const result: unknown[][] = [];
    for (const query of splitSqlStatements(c.check)) result.push(...native.selectArrays(query));
    assert.equal(result.map(row => row.join("|") + "\n").join(""), c.expectedAction);
    assert.deepEqual(native.selectArrays("PRAGMA integrity_check"), [["ok"]]);
  } finally {native.close();}
});
