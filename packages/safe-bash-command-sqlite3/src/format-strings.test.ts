import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
const cases: { name: string; input: string; stdout: string }[] = JSON.parse(readFileSync(new URL("../../safe-bash-rust/tests/fixtures/sqlite-format-strings.json", import.meta.url), "utf8"));

// Quoted conversions captured from Python SQLite and cross-checked against SQLite 3.50.4.
// Expected bytes and TEXT types captured from SQLite 3.50.4 (cross-checked against native 3.43.2; empty results changed to TEXT).
for (const item of cases) test(`async sqlite format strings: ${JSON.stringify(item.input)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual({exitCode: result.exitCode, stdout, stderr}, {exitCode: 0, stdout: item.stdout, stderr: ""});

});

for (const item of cases) test(`sync sqlite format strings: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});

for (const spec of ["s", "q", "Q", "w"]) test(`${spec} formatting obeys the command output budget`, async () => {
  let written = 0, stderr = "";
  const result = await createSqlite3Command({limits: {maxOutputBytes: 16}}).execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(`SELECT printf('%100${spec}','x');`), signal: new AbortController().signal,
    stdout: {async write(bytes) {written += bytes.length;}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.equal(result.exitCode, 1);
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
  assert.ok(written <= 16);
});
