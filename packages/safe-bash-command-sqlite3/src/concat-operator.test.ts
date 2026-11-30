import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncSqlite3 } from "./index.js";
import cases from "./concat-operator-cases.json" with { type: "json" };

// Expected bytes and storage classes captured from native SQLite 3.45.1.
for (const item of cases) test(`sqlite concatenation operator: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});
