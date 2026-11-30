import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./json5-cases.json" with {type: "json"};

// Output captured from SQLite 3.53.4.
for (const item of cases) test(`sqlite3 JSON5: ${item.sql}`, async () => {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]),
    cwd: "/", env: {}, fs: createMemoryFileSystem(), stdin: toByteSource(item.sql), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, item.stdout, ""]);
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.sql), [":memory:"]), item.stdout);
});
