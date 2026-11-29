import assert from "node:assert/strict";
import test from "node:test";
import cases from "./cte-view-cases.json" with {type: "json"};
import {evalSyncSqlite3} from "./index.js";

for (const item of cases) test(`sqlite CTE-backed view: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});
