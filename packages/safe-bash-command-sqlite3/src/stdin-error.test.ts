import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command} from "./index.js";
import cases from "./stdin-error-cases.json" with {type: "json"};

for (const item of cases) test(`sqlite error ${item.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  const context = {
    command: "sqlite3", ...createCommandArguments(["/db", ...(item.argument ? [item.sql] : [])]), cwd: "/", env: {}, fs: fs,
    stdin: toByteSource(item.argument ? "" : item.sql), signal: new AbortController().signal,
    stdout: {async write(bytes: Uint8Array) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}},
  };
  const result = await createSqlite3Command().execute(context);
  assert.deepEqual([result.exitCode !== 0, stdout], [true, item.stdout]);
  assert.notEqual(stderr, "");
  stdout = ""; stderr = "";
  const saved = await createSqlite3Command().execute({...context, ...createCommandArguments(["/db", "SELECT n FROM t ORDER BY n;"]), stdin: toByteSource("")});
  assert.deepEqual([saved.exitCode, stdout, stderr], [0, item.rows, ""]);
});
