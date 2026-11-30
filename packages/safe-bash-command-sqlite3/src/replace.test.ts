import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncSqlite3 } from "./index.js";
import cases from "./replace-cases.json" with { type: "json" };

// Expected storage classes and bytes were captured from SQLite 3.50.4.
for (const item of cases) test(`sqlite replace: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});
