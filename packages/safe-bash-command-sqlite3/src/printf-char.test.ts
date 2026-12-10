import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./printf-char-cases.json" with {type: "json"};

// Captured from native SQLite 3.45.1; hex keeps malformed UTF-8 and NUL lossless.
for (const item of cases) test(`sqlite3 printf character: ${item.name}`, async () => {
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

for (const format of ["%.1000000000c", "%1000000000c", "%.4c%.4c"]) test(`sqlite3 character formatting bounds ${format} before allocation`, async () => {
  let stderr = "";
  const result = await createSqlite3Command({limits: {maxOutputBytes: 12}}).execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(`SELECT length(printf('${format}', 'éx', 'éx'));`), signal: new AbortController().signal,
    stdout: {async write() {assert.fail("failed statement must not write output");}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
});
