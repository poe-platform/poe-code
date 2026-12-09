import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./parameter-slot-cases.json" with {type: "json"};

// Slot names and results verified against native SQLite.
for (const item of cases) test(`sqlite parameter slots: ${JSON.stringify(item.sql)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.sql), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual({exitCode: result.exitCode, stdout, stderr}, {exitCode: item.exitCode, stdout: item.stdout, stderr: item.stderr});
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.sql), [":memory:"]), item.stdout);
});

import {SqliteDatabase} from "./engine.js";

for (const [sql, expected] of [
  ["SELECT ?, ?, ?1, ?02", [11, 22, 11, 22]],
  ["SELECT ?3, ?, :x, :x, ?5, ?, ?6", [33, 44, 55, 55, 55, 66, 66]],
  ["SELECT :x, :x, ?, ?2", [11, 11, 22, 22]],
  ["SELECT ?, (SELECT ?), ?1, ?2", [11, 22, 11, 22]],
  ["WITH t AS (SELECT ? AS v) SELECT ?, v, ?1, ?2 FROM t", [22, 11, 11, 22]],
  ["SELECT ? UNION ALL SELECT ?", [11, 22]],
  ["SELECT ? FROM (SELECT ? AS v) WHERE v = ?", [11]],
] as const) test(`SDK statement slots: ${sql}`, () => {
  const db = new SqliteDatabase();
  const params = sql.includes("WHERE") ? [11, 22, 22] : [11, 22, 33, 44, 55, 66];
  assert.deepEqual(db.exec(sql, params).flatMap(result => result.rows.flat()), [...expected]);
});

test("SDK slots reset between statements and preserve explicit NULL", () => {
  const db = new SqliteDatabase();
  db.parameters.set("?1", 7);
  assert.deepEqual(db.exec("SELECT ?01,?1; SELECT ?,?1", [null]).map(result => result.rows), [[[null,null]],[[null,null]]]);
});

for (const [sql, params, rows] of [
  ["SELECT ? AS first, ?01 AS alias", [7], [[7,7]]],
  ["SELECT ? IN (SELECT ?), EXISTS(SELECT ? WHERE ?), NOT EXISTS(SELECT ? WHERE ?)", [7,7,1,1,1,0], [[1,1,1]]],
  ["SELECT ? AS v UNION ALL SELECT ? LIMIT ? OFFSET ?", [7,8,1,1], [[8]]],
  ["WITH RECURSIVE t(n) AS (SELECT ? UNION ALL SELECT n+? FROM t WHERE n<? LIMIT ?) SELECT n FROM t", [1,2,7,3], [[1],[3],[5]]],
] as const) test(`SDK nested slot propagation: ${sql}`, () => {
  assert.deepEqual(new SqliteDatabase().exec(sql, [...params])[0]!.rows, rows);
});

test("SDK mutation expressions share slots across rows and clauses", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(a,b)");
  db.exec("INSERT INTO t VALUES(?,?),(?,?)", [1,2,3,4]);
  assert.deepEqual(db.exec("UPDATE t SET a=? WHERE b=? RETURNING a,?", [8,4,9])[0]!.rows, [[8,9]]);
  assert.deepEqual(db.exec("SELECT * FROM t")[0]!.rows, [[1,2],[8,4]]);
  assert.deepEqual(db.exec("DELETE FROM t WHERE a=? RETURNING ?", [1,10])[0]!.rows, [[10]]);
});

test("SDK parameter headers retain their source spelling", () => {
  assert.deepEqual(new SqliteDatabase().exec("SELECT ?01,?1", [8]), [{columns:["?01","?1"],rows:[[8,8]]}]);
});


test("SDK parameter slots retain nested expression column names", () => {
  const db = new SqliteDatabase();
  assert.deepEqual(db.exec("SELECT ?, (SELECT ?)", [7,8])[0], {
    columns: ["?", "(SELECT ?)"], rows: [[7,8]]
  });
  assert.deepEqual(db.exec("SELECT * FROM (SELECT ?)", [7])[0], {
    columns: ["?"], rows: [[7]]
  });
});
