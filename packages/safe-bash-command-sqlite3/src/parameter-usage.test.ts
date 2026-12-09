import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./parameter-usage-cases.json" with {type: "json"};

// Captured from SQLite 3.51.0 and 3.53.4: invalid subcommands preserve bindings.
for (const item of cases) test(`async sqlite parameter usage: ${JSON.stringify(item.sql)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.sql), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual({exitCode: result.exitCode, stdout, stderr}, {exitCode: item.exitCode, stdout: item.stdout, stderr: item.stderr});

});

for (const item of cases) test(`sync sqlite parameter usage: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.sql), [":memory:"]), item.stdout);
});
