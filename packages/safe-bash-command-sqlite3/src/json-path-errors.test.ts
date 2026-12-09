import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";

async function run(args: string[], input = "") {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments(args), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  return {code: result.exitCode, stdout, stderr};
}

// Diagnostics and deferred validation checked against SQLite 3.51.0.
for (const root of ["{}", "[]", "null"]) {
  for (const path of ["bad", "$.", '$."unterminated', "$x", "$[", "$[-1]", "$[x]"]) {
    for (const argument of [true, false]) {
      test(`sqlite3 JSON path diagnostic: ${root} ${path} ${argument ? "argv" : "stdin"}`, async () => {
        const sql = `SELECT json_extract('${root}','${path}');`;
        const fails = !path.startsWith("$[") || root === "[]";
        const args = [":memory:", ...(argument ? [sql] : [])];
        const input = argument ? "" : sql;
        assert.deepEqual(await run(args, input), {
          code: fails ? 1 : 0,
          stdout: fails ? "" : "\n",
          stderr: fails ? `${argument ? "Error: stepping," : "Runtime error near line 1:"} bad JSON path: '${path}'\n` : "",
        });
        assert.equal(evalSyncSqlite3(new TextEncoder().encode(input), args), fails ? undefined : "\n");
      });
    }
  }
}

for (const expression of [
  "json_type('{}','bad')", "json_array_length('[]','$[x]')",
  "json_set('{}','bad',1)", "json_insert('{}','bad',1)", "json_replace('{}','bad',1)",
  "json_remove('{}','bad')",
]) test(`sqlite3 JSON path caller: ${expression}`, async () => {
  const path = expression.includes("$[x]") ? "$[x]" : "bad";
  const args = [":memory:", `SELECT ${expression};`];
  assert.deepEqual(await run(args), {code: 1, stdout: "", stderr: `Error: stepping, bad JSON path: '${path}'\n`});
  assert.equal(evalSyncSqlite3(undefined, args), undefined);
});

for (const argument of [true, false]) test(`sqlite3 valid and missing JSON paths: ${argument ? "argv" : "stdin"}`, async () => {
  const sql = `SELECT json_extract('{"a":[7]}','$.a[0]'), json_extract('{}','$.missing'),
    json_extract('{}','$.missing[bad]'), json_extract('{"a":{}}','$.a[bad]');`;
  const args = [":memory:", ...(argument ? [sql] : [])];
  const input = argument ? "" : sql;
  assert.deepEqual(await run(args, input), {code: 0, stdout: "7|||\n", stderr: ""});
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(input), args), "7|||\n");
});

for (const bail of ["", ".bail on\n"]) test(`sqlite3 stdin JSON path error skips the failed batch: ${bail || "continue"}`, async () => {
  const input = `${bail}.print before\nSELECT\n json_extract('{}','bad'); SELECT 99;\nSELECT 42;\n`;
  assert.deepEqual(await run([":memory:"], input), {
    code: 1, stdout: bail ? "before\n" : "before\n42\n",
    stderr: `Runtime error near line ${bail ? 3 : 2}: bad JSON path: 'bad'\n`,
  });
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(input), [":memory:"]), undefined);
});
