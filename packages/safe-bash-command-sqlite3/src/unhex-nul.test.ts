import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncSqlite3 } from "./index.js";
import cases from "./unhex-nul-cases.json" with { type: "json" };

// Expected bytes and storage classes match SQLite 3.51.0 and 3.53.4.
for (const item of cases) test(`sqlite unhex NUL: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});
