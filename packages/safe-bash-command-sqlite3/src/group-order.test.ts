import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { evalSyncSqlite3 } from "./index.js";

const cases: { name: string; sql: string; stdout: string }[] = JSON.parse(
  readFileSync(new URL("../../safe-bash-rust/tests/fixtures/sqlite-group-order.json", import.meta.url), "utf8")
);
for (const item of cases) {
  test(`sqlite3 group traversal: ${item.name}`, () => {
    assert.equal(evalSyncSqlite3(new Uint8Array(), [":memory:", item.sql]), item.stdout);
  });
}
