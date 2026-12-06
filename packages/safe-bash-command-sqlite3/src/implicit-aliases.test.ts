import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import {evalSyncSqlite3} from "./index.js";
const cases: { name: string; input: string; stdout: string }[] = JSON.parse(readFileSync(new URL("../../safe-bash-rust/tests/fixtures/sqlite-implicit-aliases.json", import.meta.url), "utf8"));

// Expected result names and values captured from native SQLite 3.50.4.
for (const item of cases) test(`sqlite implicit aliases: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});
