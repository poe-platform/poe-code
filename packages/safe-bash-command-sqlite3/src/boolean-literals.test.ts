import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./boolean-literals-cases.json" with {type: "json"};

// SQLite 3.51.0 native reference for boolean literals and column-name precedence.
for (const item of cases) test(`sqlite3 boolean literals: ${item.args[0]} ${item.args.at(-1)}`, async () => {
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

test("derived query labels do not shadow boolean literals", () => {
  for (const sql of [
    "WITH t(true,false) AS (VALUES(7,8)) SELECT true,false FROM t;",
    "SELECT true,false FROM (SELECT 7 AS true,8 AS false);",
  ]) {
    assert.equal(evalSyncSqlite3(new Uint8Array(), ["-quote", ":memory:", sql]), "1,0\n");
  }
});

test("boolean-named columns retain their affinity and collation", () => {
  for (const [sql, expected] of [
    ["CREATE TABLE t(true INTEGER); INSERT INTO t VALUES(7); SELECT true='7' FROM t;", "1\n"],
    ["CREATE TABLE t(true TEXT COLLATE NOCASE); INSERT INTO t VALUES('A'); SELECT true='a',true COLLATE BINARY='a' FROM t;", "1,0\n"],
  ] as const) {
    assert.equal(evalSyncSqlite3(new Uint8Array(), ["-quote", ":memory:", sql]), expected);
  }
});
