import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncSqlite3 } from "./index.js";
import cases from "./datetime-shift-cases.json" with { type: "json" };

// Captured from upstream SQLite 3.50.4, including text storage and NULL results.
for (const item of cases) test(`sqlite numeric date shifts: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});
