import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./json-blob-cases.json" with {type: "json"};

// Captured byte-for-byte from the official SQLite 3.53.4 CLI. JSON BLOBs
// escape every byte as \u00xx, including bytes belonging to valid UTF-8.
for (const item of cases) test(`sqlite3 JSON BLOB encoding: ${item.name}`, async () => {
  const args = ["-json", ":memory:"];
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments(args),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, item.stdout, ""]);
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), args), item.stdout);
});
