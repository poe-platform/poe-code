import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import test from "node:test";
import init from "@sqlite.org/sqlite-wasm";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./indexes-cases.json" with {type: "json"};

const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
const sqlite = await init({wasmBinary} as Parameters<typeof init>[0]);

for (const mode of ["async", "sync", "injected"]) {
  for (const item of cases) test(`indexes (${mode}): ${item.name}`, async () => {
    if (mode === "sync") {
      assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.sql), [":memory:"]), item.stdout);
      return;
    }
    const db = mode === "injected" ? new sqlite.oo1.DB() : undefined;
    let stdout = "", stderr = "";
    try {
      const result = await createSqlite3Command(db ? {engine: {exec(sql: string) {
        const rows: (string | number | bigint | Uint8Array | null)[][] = [];
        const columns: string[] = [];
        db.exec({sql, rowMode: "array", resultRows: rows, columnNames: columns});
        return [{rows, columns}];
      }}} : {}).execute({
        command: "sqlite3", ...createCommandArguments([":memory:"]),
        cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.sql), signal: new AbortController().signal,
        stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
      });
      assert.deepEqual([result.exitCode, stdout, stderr], [0, item.stdout, ""]);
    } finally {db?.close();}
  });
}
