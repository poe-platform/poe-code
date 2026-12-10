import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./parameter-list-cases.json" with {type: "json"};

// Captured from native SQLite: parameter lists sort keys and align by UTF-8 bytes.
for (const item of cases) test(`sqlite list parameters: ${JSON.stringify(item.sql)}`, async () => {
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

test("parameter list counts padding toward output limits", async () => {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command({limits: {maxOutputBytes: 10}}).execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(".param set @longer 3\n.param set @a hello\n.param list\n"),
    signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stdout, "");
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
});
