import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./tables-temporary-cases.json" with {type: "json"};

for (const item of cases) {
  test(`sync SQLite qualifies temporary table names: ${item.sql}`, () => {
    assert.equal(evalSyncSqlite3(undefined, [":memory:", item.sql]), item.stdout);
  });
  test(`async SQLite qualifies temporary table names: ${item.sql}`, async () => {
    let stdout = "", stderr = "";
    const result = await createSqlite3Command().execute({
      command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.sql), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual([result.exitCode, stderr], [0, ""]);
    assert.equal(stdout, item.stdout);
  });
}
