import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./printf-decimal-cases.json" with {type: "json"};

// Expected decimal conversions from native SQLite 3.45.1.
for (const c of cases) test(`sqlite3 ${c.name}`, async () => {
  assert.equal(evalSyncSqlite3(undefined, [":memory:", c.input]), c.stdout);
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(c.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, c.stdout, ""]);
});
