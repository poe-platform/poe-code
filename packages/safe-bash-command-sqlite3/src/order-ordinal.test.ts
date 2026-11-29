import {SqliteDatabase} from "./engine.js";
import assert from "node:assert/strict";
import test from "node:test";
import {evalSyncSqlite3} from "./index.js";
import cases from "./order-ordinal-cases.json" with {type: "json"};

for (const c of cases) test(`sqlite ORDER BY positions matches native: ${c.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(c.input), [":memory:"]), c.stdout);
});

for (const order of ["0", "-1", "3", "1, 3"]) test(`sqlite rejects out-of-range ORDER BY ${order}`, () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(a,b)");
  assert.throws(() => db.exec(`SELECT * FROM t ORDER BY ${order}`), /ORDER BY term out of range - should be between 1 and 2/);
});
