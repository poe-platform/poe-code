import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncSqlite3 } from "./index.js";
import cases from "./char-coercion-cases.json" with { type: "json" };

// Expected bytes and storage classes match SQLite 3.43.2.
for (const item of cases) test(`sqlite char coercion: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});
