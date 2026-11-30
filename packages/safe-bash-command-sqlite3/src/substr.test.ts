// Shared expectations captured from native SQLite 3.45.1.
import assert from "node:assert/strict";
import test from "node:test";
import {evalSyncSqlite3} from "./index.js";
import cases from "./substr-cases.json" with {type: "json"};

for (const item of cases) test(`sqlite substr matches native SQLite: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});
