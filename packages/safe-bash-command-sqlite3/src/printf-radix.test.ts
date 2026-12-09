import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./printf-radix-cases.json" with {type: "json"};

// Expected output captured from native SQLite 3.45.1.
for (const item of cases) test(`sqlite3 printf radix: ${item.name}`, async () => {
  let stdout = "", stderr = "";
  const args = [":memory:"];
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments(args),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, item.stdout, ""]);
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), args), item.stdout);
});

for (const format of ["%999999999999999999999x", "%.999999999999999999999o", "%#032X", "%020x%020x"]) {
  test(`sqlite3 bounds radix padding: ${format}`, async () => {
    let stderr = "";
    const result = await createSqlite3Command({limits: {maxOutputBytes: 32}}).execute({
      command: "sqlite3", ...createCommandArguments([":memory:", `SELECT printf('${format}',255,255);`]),
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: {async write() {assert.fail("over-budget formatting must not emit output");}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("maxOutputBytes"), stderr);
  });
}
