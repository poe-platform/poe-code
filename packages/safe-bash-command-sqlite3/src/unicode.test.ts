import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncSqlite3 } from "./index.js";
import cases from "./unicode-cases.json" with { type: "json" };

// Expected values and storage classes were captured from SQLite 3.45.1 and 3.51.0.
for (const item of cases) test(`sqlite unicode: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});
