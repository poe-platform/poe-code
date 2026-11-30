import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncSqlite3 } from "./index.js";
import cases from "./concat-cases.json" with { type: "json" };

// Expected bytes and storage classes captured from SQLite 3.51.0 (functions) and 3.43.2 (operator).
for (const item of cases) test(`sqlite concat: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});
