import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./iif-cases.json" with {type: "json"};

// Native SQLite 3.53.4 reference for IIF/IF condition pairs, short-circuiting, and result types.
for (const item of cases) test(`sqlite3 IIF/IF: ${item.name}`, async () => {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
  if (item.exitCode === 0) assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), item.args), item.stdout);
  else assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), item.args), undefined);
});

for (const name of ["iif", "if"]) test(`sqlite3 ${name} rejects fewer than two arguments`, async () => {
  const {SqliteDatabase} = await import("./engine.js");
  const db = new SqliteDatabase();
  for (const args of ["", "1"]) {
    assert.throws(() => db.exec(`SELECT ${name}(${args})`), {message: `in prepare, wrong number of arguments to function ${name}()`});
  }
});
