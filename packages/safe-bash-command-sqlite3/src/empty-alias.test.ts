import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";

for (const query of [
  'SELECT 1 AS "";',
  'SELECT x AS "" FROM t;',
  'SELECT SUM(x) AS "" FROM t;',
  'SELECT ROW_NUMBER() OVER () AS "" FROM t;',
  'SELECT CAST(1 AS TEXT) AS "";',
  'INSERT INTO t VALUES(1) RETURNING x AS "";',
  'UPDATE t SET x=1 RETURNING x AS "";',
  'DELETE FROM t RETURNING x AS "";',
]) for (const mode of ["list", "json"]) {
  test(`preserves an empty alias in ${mode}: ${query}`, async () => {
    const script = `CREATE TABLE t(x); INSERT INTO t VALUES(1);\n.mode ${mode}\n.headers on\n${query}`;
    const expected = mode === "list" ? "\n1\n" : query.includes("CAST") ? '[{"":"1"}]\n' : '[{"":1}]\n';
    let stdout = "", stderr = "";
    const result = await createSqlite3Command().execute({
      command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(script), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0, expected, ""]);
    assert.equal(evalSyncSqlite3(new TextEncoder().encode(script), [":memory:"]), expected);
  });
}
