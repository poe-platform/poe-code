import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./recursive-limit-cases.json" with {type: "json"};

for (const c of cases) {
  test(`sync SQLite recursive LIMIT: ${c.name}`, () => {
    assert.equal(evalSyncSqlite3(undefined, [":memory:", c.script]), c.stdout);
  });
  test(`async SQLite recursive LIMIT: ${c.name}`, async () => {
    let stdout = "", stderr = "";
    const result = await createSqlite3Command().execute({
      command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(c.script), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.deepEqual({code: result.exitCode, stdout, stderr}, {code: 0, stdout: c.stdout, stderr: ""});
  });
}

for (const prefix of ["WITH", "WITH RECURSIVE"]) {
  test(`quoted recursive CTE name after ${prefix}`, () => {
    const query = `${prefix} "recursive"(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM "recursive" LIMIT 2) SELECT n FROM "recursive";`;
    assert.equal(evalSyncSqlite3(undefined, [":memory:", query]), "1\n2\n");
  });
}


import {SqliteDatabase} from "./engine.js";

test("zero recursive LIMIT still validates referenced columns", () => {
  assert.throws(() => new SqliteDatabase().exec("WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT missing FROM t LIMIT 0) SELECT n FROM t"), /no such column/);
});
