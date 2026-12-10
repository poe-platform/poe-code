import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command} from "./index.js";
import cases from "./integer-overflow-cases.json" with {type: "json"};

// Exit codes and output captured from the native SQLite 3.51.0 shell.
for (const item of cases) test(`sqlite integer overflow ${item.name}`, async () => {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:", ...(item.argument ? [item.sql] : [])]),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(item.argument ? "" : item.sql), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.code, item.stdout, item.stderr]);
});
