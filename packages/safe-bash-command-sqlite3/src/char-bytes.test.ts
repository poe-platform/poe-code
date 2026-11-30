import assert from "node:assert/strict";
import test from "node:test";
import { SqliteDatabase } from "./engine.js";
import cases from "./char-bytes-cases.json" with { type: "json" };

// Byte expectations captured from native SQLite 3.45.1.
for (const item of cases) test(`char preserves SQLite TEXT bytes: ${item.name}`, () => {
  const db = new SqliteDatabase();
  const expected = [["text", item.hex, "blob", item.hex]];
  const query = "SELECT typeof(v),hex(v),typeof(CAST(v AS BLOB)),hex(CAST(v AS BLOB)) FROM t";
  assert.deepEqual(db.exec(`SELECT typeof(${item.expression}),hex(${item.expression}),typeof(CAST(${item.expression} AS BLOB)),hex(CAST(${item.expression} AS BLOB))`)[0]!.rows, expected);
  db.exec(`CREATE TABLE t(v TEXT); INSERT INTO t VALUES(${item.expression});`);
  assert.deepEqual(db.exec(query)[0]!.rows, expected);
  const reopened = new SqliteDatabase();
  reopened.loadFromBytes(db.serializeToBytes());
  assert.deepEqual(reopened.exec(query)[0]!.rows, expected);
});
