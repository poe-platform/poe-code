import assert from "node:assert/strict";
import test from "node:test";
import {evalSyncSqlite3} from "./index.js";
import cases from "../../safe-bash-rust/tests/fixtures/sqlite-implicit-aliases.json" with {type: "json"};

// Expected result names and values captured from native SQLite 3.50.4.
for (const item of cases) test(`sqlite implicit aliases: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});
