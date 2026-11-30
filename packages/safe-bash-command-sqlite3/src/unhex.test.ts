import assert from "node:assert/strict";
import test from "node:test";
import {evalSyncSqlite3} from "./index.js";
import cases from "./unhex-cases.json" with {type: "json"};

// Expected output was captured from native SQLite 3.43.2.
for (const item of cases) test(`sqlite unhex follows SQLite byte, separator and coercion semantics: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});
