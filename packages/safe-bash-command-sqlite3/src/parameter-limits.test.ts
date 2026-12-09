import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import {SqliteDatabase} from "./engine.js";
import cases from "./parameter-limit-cases.json" with {type: "json"};

for (const item of cases) test(`SQLite parameter limits: ${item.name}`, async () => {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.sql), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual({exitCode: result.exitCode, stdout, stderr},
    {exitCode: item.exitCode, stdout: item.stdout, stderr: item.stderr});
  // The synchronous fast path declines errors so the command can report them.
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.sql), [":memory:"]),
    item.exitCode ? undefined : item.stdout);
});

for (const expression of ["?0", "?00", "?2147483648", "?99999999999999999999999999999", "?2147483647, ?", "?2147483647, :next"]) {
  test(`SDK rejects invalid parameter slots: ${expression}`, () => {
    const db = new SqliteDatabase();
    assert.throws(() => db.exec(`SELECT ${expression}`), (error: Error) =>
      error.message.startsWith("in prepare, "));
  });
}

for (const sql of ["INSERT INTO t VALUES(3),(?0)", "UPDATE t SET n=3 RETURNING ?0", "DELETE FROM t RETURNING ?0"]) {
  test(`SDK validates before mutation: ${sql}`, () => {
    const db = new SqliteDatabase();
    db.exec("CREATE TABLE t(n); INSERT INTO t VALUES(1),(2)");
    assert.throws(() => db.exec(sql), {message: "in prepare, variable number must be between ?1 and ?2147483647"});
    assert.deepEqual(db.exec("SELECT n FROM t ORDER BY n")[0]!.rows, [[1], [2]]);
  });
}

test("SDK preserves leading-zero aliases and sparse high slots", () => {
  const db = new SqliteDatabase();
  assert.deepEqual(db.exec("SELECT ?00000000000000000000000000001,?1,?2147483647", [7])[0]!.rows, [[7,7,null]]);
});
