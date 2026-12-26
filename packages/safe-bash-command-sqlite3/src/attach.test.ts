import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import test from "node:test";
import init from "@sqlite.org/sqlite-wasm";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import {SqliteDatabase} from "./engine.js";

const setup = "CREATE TABLE kept(v); INSERT INTO kept VALUES('main'); CREATE TEMP TABLE scratch(v); INSERT INTO scratch VALUES('temp');";
const inspect = "SELECT v FROM main.kept; SELECT v FROM temp.scratch; PRAGMA database_list;";

for (const [operation, sql] of [
  ["ATTACH", "ATTACH ':memory:' AS extra;"],
  ["ATTACH", "/* comment */ attach database ':memory:' as extra;"],
  ["DETACH", "DETACH missing;"],
  ["DETACH", "detach database main;"],
  ["DETACH", "DETACH temp;"],
] as const) {
  const message = `${operation} is unsupported by the built-in SQLite engine`;
  test(`built-in SQLite rejects ${sql} without changing main or temp`, () => {
    const db = new SqliteDatabase();
    db.exec(setup);
    const before = db.exec(inspect);
    assert.throws(() => db.exec(sql), {message});
    assert.deepEqual(db.exec(inspect), before);
  });

  test(`synchronous SQLite defers ${sql}`, () => {
    assert.equal(evalSyncSqlite3(new TextEncoder().encode(sql), [":memory:"]), undefined);
    assert.equal(evalSyncSqlite3(undefined, [":memory:", sql]), undefined);
  });

  for (const input of ["argument", "stdin"]) test(`SQLite ${input} rejects ${sql} at the originating statement`, async () => {
    // Arguments stop at the error; stdin continues so existing data can be checked.
    const script = `${setup}\n${sql}\n${inspect}`;
    let stdout = "", stderr = "";
    const fs = createMemoryFuseFileSystem();
    try {
      const result = await createSqlite3Command().execute({
        command: "sqlite3", ...createCommandArguments(input === "argument" ? [":memory:", script] : [":memory:"]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: toByteSource(input === "stdin" ? script : ""),
        stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
      });
      assert.deepEqual([result.exitCode, stdout, stderr], [1,
        input === "stdin" ? "main\ntemp\n0|main|\n1|temp|\n" : "", `Error: ${message}\n`]);
    } finally {await fs.destroy();}
  });
}

test("SQLite forwards ATTACH and DETACH to a supporting injected engine", async () => {
  const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
  const sqlite = await init({wasmBinary} as Parameters<typeof init>[0]);
  const db = new sqlite.oo1.DB();
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createSqlite3Command({engine: {exec(sql: string) {
      const rows: (string | number | bigint | Uint8Array | null)[][] = [];
      const columns: string[] = [];
      db.exec({sql, rowMode: "array", resultRows: rows, columnNames: columns});
      return [{rows, columns}];
    }}}).execute({
      command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: toByteSource(`${setup}
ATTACH ':memory:' AS extra;
CREATE TABLE extra.t(v); INSERT INTO extra.t VALUES('attached');
SELECT v FROM extra.t; PRAGMA database_list;
DETACH extra;
${inspect}`),
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0,
      "attached\n0|main|\n1|temp|\n2|extra|\nmain\ntemp\n0|main|\n1|temp|\n", ""]);
  } finally {db.close(); await fs.destroy();}
});
