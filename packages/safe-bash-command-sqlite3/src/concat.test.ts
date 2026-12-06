import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncSqlite3 } from "./index.js";
import cases from "./concat-cases.json" with { type: "json" };

const additionalCases: { name: string; input: string; stdout: string }[] = JSON.parse(readFileSync(new URL("../../safe-bash-rust/tests/fixtures/sqlite-concat.json", import.meta.url), "utf8"));

// Expected bytes and storage classes captured from SQLite 3.51.0 (functions) and 3.43.2 (operator).
for (const item of [...cases, ...additionalCases]) test(`sqlite concat: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});
