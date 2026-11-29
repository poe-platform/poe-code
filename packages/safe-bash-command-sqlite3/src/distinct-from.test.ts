import assert from "node:assert/strict";
import test from "node:test";
import {evalSyncSqlite3} from "./index.js";
import cases from "./distinct-from-cases.json" with {type: "json"};

for (const c of cases) test(`sqlite distinct-from matches native: ${c.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(c.input), [":memory:"]), c.stdout);
});
