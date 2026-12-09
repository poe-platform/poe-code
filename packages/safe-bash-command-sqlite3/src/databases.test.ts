import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import init from "@sqlite.org/sqlite-wasm";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3, type Sqlite3CommandsOptions} from "./index.js";
import {SqliteDatabase} from "./engine.js";
import cases from "./databases-cases.json" with {type: "json"};

const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
const sqlite = await init({wasmBinary} as Parameters<typeof init>[0]);

for (const mode of ["async", "sync", "injected"]) {
  for (const item of cases) test(`databases ${mode}: ${item.name}`, async () => {
    if (mode === "sync") {
      // Connection/file commands are delegated by the stdout-only fast path.
      assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.sql), [":memory:"]),
        item.sql.includes(".open") ? undefined : item.stdout);
      return;
    }
    const connections: InstanceType<typeof sqlite.oo1.DB>[] = [];
    const options: Sqlite3CommandsOptions = mode === "async" ? {} : {engine: () => {
      const db = new sqlite.oo1.DB();
      // The SQLite shell permits its reserved sqlite_parameters table.
      db.exec("PRAGMA writable_schema=ON");
      connections.push(db);
      return {exec(sql: string, bind: (string | number | bigint | Uint8Array | null)[] = []) {
        const rows: (string | number | bigint | Uint8Array | null)[][] = [];
        const columns: string[] = [];
        db.exec({sql, bind, rowMode: "array", resultRows: rows, columnNames: columns});
        return [{rows, columns}];
      }};
    }};
    let stdout = "", stderr = "";
    try {
      const result = await createSqlite3Command(options).execute({
        command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
        fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.sql), signal: new AbortController().signal,
        stdout: {async write(chunk) {stdout += new TextDecoder().decode(chunk);}},
        stderr: {async write(chunk) {stderr += new TextDecoder().decode(chunk);}},
      });
      assert.deepEqual([result.exitCode, stdout, stderr], [0, item.stdout, ""]);
    } finally {for (const db of connections) db.close();}
  });
}

test("database_list tracks connection state independently from serialized database contents", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE saved(v)");
  const bytes = db.serializeToBytes();
  db.exec("BEGIN; CREATE TEMP TABLE scratch(v); ROLLBACK;");
  assert.deepEqual(db.executeStatement("PRAGMA database_list")?.rows, [[0, "main", ""], [1, "temp", ""]]);
  assert.deepEqual(db.serializeToBytes(), bytes);
  const reopened = new SqliteDatabase();
  reopened.loadFromBytes(db.serializeToBytes());
  assert.deepEqual(reopened.executeStatement("PRAGMA database_list")?.rows, [[0, "main", ""]]);
});
