import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./quote-real-cases.json" with {type: "json"};

// Expected QUOTE output and round trips from native SQLite 3.50.4 (also matching the SQLite 3.51.0 numeric probes).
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
