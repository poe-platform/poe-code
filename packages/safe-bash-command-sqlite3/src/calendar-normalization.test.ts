import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import init from "@sqlite.org/sqlite-wasm";
import { evalSyncSqlite3 } from "./index.js";
import cases from "./calendar-normalization-cases.json" with { type: "json" };

const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
const sqlite = await init({ wasmBinary } as Parameters<typeof init>[0]);

// Shared expectations captured from native SQLite 3.50.4.
for (const item of cases) {
  test(`sqlite calendar normalization: ${item.name}`, () => {
    const db = new sqlite.oo1.DB();
    try {
      assert.equal(db.selectArrays(item.input).map(row => row.join("|") + "\n").join(""), item.stdout);
    } finally {
      db.close();
    }
    assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
  });
}
