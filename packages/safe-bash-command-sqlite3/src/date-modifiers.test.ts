import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import init from "@sqlite.org/sqlite-wasm";
import { evalSyncSqlite3 } from "./index.js";
import cases from "./date-modifiers-cases.json" with { type: "json" };

const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
const sqlite = await init({ wasmBinary } as Parameters<typeof init>[0]);

for (const item of cases) {
  test(`upstream SQLite date modifiers: ${item.name}`, () => {
    const db = new sqlite.oo1.DB();
    try {
      if (item.setup) db.exec(item.setup);
      assert.equal(db.selectArrays(item.query).map(row => row.join("|") + "\n").join(""), item.stdout);
    } finally {
      db.close();
    }
  });
  test(`TypeScript date modifiers: ${item.name}`, () => {
    assert.equal(evalSyncSqlite3(undefined, [":memory:", item.setup + item.query]), item.stdout);
  });
}
