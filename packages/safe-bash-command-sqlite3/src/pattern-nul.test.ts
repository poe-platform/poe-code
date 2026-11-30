import assert from "node:assert/strict";
import test from "node:test";
import {evalSyncSqlite3} from "./index.js";
import cases from "./pattern-nul-cases.json" with {type: "json"};

for (const item of cases) test(`sqlite patterns stop at NUL: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});
