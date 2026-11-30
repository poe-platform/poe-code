import assert from "node:assert/strict";
import test from "node:test";
import {evalSyncSqlite3} from "./index.js";
import cases from "./text-index-cases.json" with {type: "json"};

// Fixtures captured from native SQLite 3.43.2, preserving results as hex or integers.
for (const item of cases) test(`sqlite byte indexing matches native: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});
