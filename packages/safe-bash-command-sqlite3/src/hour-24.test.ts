import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import init from "@sqlite.org/sqlite-wasm";
import { evalSyncSqlite3 } from "./index.js";
import cases from "./hour-24-cases.json" with { type: "json" };

const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
const sqlite = await init({ wasmBinary } as Parameters<typeof init>[0]);

// Shared expectations captured from native SQLite 3.50.4.
for (const item of cases) {
  test(`sqlite hour-24 calendar fields: ${item.name}`, () => {
    const db = new sqlite.oo1.DB();
    try {
      let stdout = "";
      for (const sql of item.input.trim().split("\n")) {
        db.exec({ sql, rowMode: "array", callback: row => { stdout += row.join("|") + "\n"; } });
      }
      assert.equal(stdout, item.stdout);
    } finally {
      db.close();
    }
    assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
  });
}

for (const input of ["24:30:00", "2024-01-31 24:30:00"]) {
  test(`sqlite hour-24 clock shift: ${input}`, () => {
    const sql = `SELECT datetime('${input}', '+00:00'), datetime('${input}', '+01:00');`;
    const db = new sqlite.oo1.DB();
    try {
      const expected = db.selectArrays(sql).map(row => row.join("|") + "\n").join("");
      assert.equal(evalSyncSqlite3(new TextEncoder().encode(sql), [":memory:"]), expected);
    } finally {
      db.close();
    }
  });
}
