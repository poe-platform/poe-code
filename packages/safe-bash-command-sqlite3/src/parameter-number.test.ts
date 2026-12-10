import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./parameter-number-cases.json" with {type: "json"};

// Captured from SQLite 3.51.0: numbered CLI bindings use their complete names.
for (const item of cases) test(`sqlite numbered bindings: ${JSON.stringify(item.sql)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.sql), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual({exitCode: result.exitCode, stdout, stderr}, {exitCode: item.exitCode, stdout: item.stdout, stderr: item.stderr});
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.sql), [":memory:"]), item.stdout);
});

// CLI keys must not override SDK positional arguments.
import {SqliteDatabase} from "./engine.js";

test("numbered bindings preserve SDK positional arguments", () => {
  const db = new SqliteDatabase();
  db.parameters.set("?1", 7);
  db.parameters.set("1", 8);
  assert.deepEqual(db.exec("SELECT ?1,?2,?1", [42, 43])[0]!.rows, [[42, 43, 42]]);
  assert.deepEqual(db.exec("SELECT ?1")[0]!.rows, [[7]]);
  db.parameters.delete("?1");
  assert.deepEqual(db.exec("SELECT ?1")[0]!.rows, [[8]]);
});
