import assert from "node:assert/strict";
import test from "node:test";
import { SqliteDatabase } from "./engine.js";
import { evalSyncSqlite3 } from "./index.js";
import cases from "./unhex-nul-cases.json" with { type: "json" };

// Direct, column, and stored-result expectations captured from native SQLite 3.50.4.
for (const item of cases) test(`sqlite UNHEX NUL boundary: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
  const db = new SqliteDatabase();
  db.exec(item.input);
  const reopened = new SqliteDatabase();
  reopened.loadFromBytes(db.serializeToBytes());
  const [type, hex] = item.stdout.trimEnd().split("\n").at(-1)!.split("|");
  assert.deepEqual(reopened.exec("SELECT typeof(value),hex(value) FROM decoded;")[0]!.rows, [[type, hex]]);
});
