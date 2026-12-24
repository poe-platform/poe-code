import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { SqliteDatabase } from "./engine.js";
import { createSqlite3Command, evalSyncSqlite3 } from "./index.js";

// Recorded native SQLite 3.53.1 results: these functions return REAL
// even when their result is integral. SIGN and integer literals remain INTEGER.
for (const [expression, expected] of [
  ["sqrt(9)", 3], ["power(2,3)", 8], ["pow(2,3)", 8],
  ["exp(0)", 1], ["ln(1)", 0], ["log(100)", 2],
  ["log(2,8)", 3], ["log10(100)", 2], ["log2(8)", 3],
  ["sin(0)", 0], ["cos(0)", 1], ["tan(0)", 0],
  ["asin(0)", 0], ["acos(1)", 0], ["atan(0)", 0], ["atan2(0,1)", 0],
  ["degrees(0)", 0], ["radians(0)", 0], ["mod(8,3)", 2], ["pi()", Math.PI]
] as const) {
  test(`math result retains REAL storage: ${expression}`, () => {
    assert.deepEqual(new SqliteDatabase().exec(
      `SELECT ${expression}, typeof(${expression}), typeof(sign(${expression})), typeof(3)`
    )[0]!.rows, [[new Number(expected), "real", "integer", "integer"]]);
  });
}

test("REAL math results survive expressions, subqueries and database storage", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE results(value); INSERT INTO results VALUES(sqrt(9)),(power(2,3));");
  assert.deepEqual(db.exec("SELECT typeof(value), typeof(value+1), value/2 FROM results")[0]!.rows,
    [["real", "real", new Number(1.5)], ["real", "real", new Number(4)]]);
  assert.deepEqual(db.exec("SELECT typeof(value), value/2 FROM (SELECT sqrt(9) AS value)")[0]!.rows,
    [["real", new Number(1.5)]]);
});

test("sqlite3 prints integral math results as REAL in list output", async () => {
  const sql = "SELECT sqrt(9),power(2,3),pi()>3; SELECT typeof(sqrt(9)),typeof(power(2,3));";
  const expected = "3.0|8.0|1\nreal|real\n";
  assert.equal(evalSyncSqlite3(undefined, [":memory:", sql]), expected);
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(sql), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, expected, ""]);
});
