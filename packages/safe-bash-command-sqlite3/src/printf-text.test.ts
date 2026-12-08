import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./printf-text-cases.json" with {type: "json"};

// Native SQLite 3.45.1 reference; hex() preserves malformed and partial UTF-8.
for (const c of cases) test(`sqlite3 ${c.name}`, async () => {
  assert.equal(evalSyncSqlite3(undefined, [":memory:", c.input]), c.stdout);
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
    fs: createMemoryFileSystem().fuse!, stdin: toByteSource(c.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, c.stdout, ""]);
});

for (const format of ["%1000000000q", "%.1000000000c", "%Q%Q", "%q"]) {
  test(`sqlite3 bounds text-format expansion: ${format}`, async () => {
    let stderr = "";
    const value = "'".repeat(80).replaceAll("'", "''");
    const result = await createSqlite3Command({limits: {maxOutputBytes: 128}}).execute({
      command: "sqlite3", ...createCommandArguments([":memory:", `SELECT printf('${format}','${value}','${value}');`]),
      cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: {async write() {assert.fail("over-budget formatting must not emit output");}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("maxOutputBytes"), stderr);
  });
}
