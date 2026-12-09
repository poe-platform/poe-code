import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./parameter-cases.json" with {type: "json"};

for (const c of cases) {
  test(`sync SQLite parameter: ${c.name}`, () => {
    assert.equal(evalSyncSqlite3(undefined, [":memory:", c.script]), c.stdout);
  });
  test(`async SQLite parameter: ${c.name}`, async () => {
    let stdout = "", stderr = "";
    const result = await createSqlite3Command().execute({
      command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(c.script), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.deepEqual({code: result.exitCode, stdout, stderr}, {code: 0, stdout: c.stdout, stderr: ""});
  });
}
