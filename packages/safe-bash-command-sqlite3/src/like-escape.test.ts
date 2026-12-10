import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import init from "@sqlite.org/sqlite-wasm";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { SqliteDatabase } from "./engine.js";
import { createSqlite3Command } from "./index.js";

const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
const sqlite = await init({ wasmBinary } as Parameters<typeof init>[0]);
const escapeError = "ESCAPE expression must be a single character";

for (const escape of ["NULL", "0", "''", "'xx'", "char(0)", "'!'||char(0)||'!'", "'😀'", "x'21'"]) {
  for (const [pattern, value] of [["'a%'", "'abc'"], ["'a0%'", "'a%'"], ["'a😀%'", "'a%'"], ["NULL", "'a'"], ["'a'", "NULL"]]) {
    for (const expression of [
      `like(${pattern},${value},${escape})`,
      `${value} LIKE ${pattern} ESCAPE ${escape}`,
    ]) {
      test(`LIKE escape agrees with SQLite: ${expression}`, async () => {
        const sql = `SELECT ${expression}, NOT (${expression})`;
        const native = new sqlite.oo1.DB();
        const safe = new SqliteDatabase();
        let rows;
        try {
          rows = native.selectArrays(sql);
        } catch (error) {
          assert.ok(String(error).includes(escapeError));
        } finally {
          native.close();
        }
        if (rows) assert.deepEqual(safe.exec(sql)[0]!.rows, rows);
        else assert.throws(() => safe.exec(sql), { message: `stepping, ${escapeError}` });

        let stdout = "", stderr = "";
        const result = await createSqlite3Command().execute({
          command: "sqlite3", ...createCommandArguments([":memory:", sql]),
          cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
          signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, rows ? 0 : 1);
        assert.equal(stdout, rows ? rows.map(row => row.join("|")).join("\n") + "\n" : "");
        if (rows) assert.equal(stderr, "");
        else assert.ok(stderr.includes(escapeError));
      });
    }
  }
}

for (const expression of ["like(p,v,e)", "v LIKE p ESCAPE e"]) {
  test(`LIKE escape WHERE and mutations preserve stored strings: ${expression}`, () => {
    const safe = new SqliteDatabase();
    const native = new sqlite.oo1.DB();
    try {
      const setup = "CREATE TABLE t(v,p,e,n); INSERT INTO t VALUES('a%','a!%','!'||char(0)||'suffix',0),('abc','a%',NULL,0),('b','a%','!',0)";
      safe.exec(setup);
      native.exec(setup);
      for (const sql of [
        `SELECT v FROM t WHERE ${expression}`,
        `SELECT v FROM t WHERE NOT (${expression})`,
        `UPDATE t SET n=1 WHERE ${expression}`,
        "SELECT v,hex(p),hex(e),n FROM t ORDER BY v",
        `DELETE FROM t WHERE NOT (${expression})`,
        "SELECT v,hex(p),hex(e),n FROM t ORDER BY v",
        "SELECT like('a%','abc'), 'abc' LIKE 'a%', like(NULL,'abc')",
      ]) {
        if (sql.startsWith("SELECT")) assert.deepEqual(safe.exec(sql)[0]!.rows, native.selectArrays(sql));
        else { safe.exec(sql); native.exec(sql); }
      }
    } finally { native.close(); }
  });
}

for (const expression of ["like(p,v,e)", "v LIKE p ESCAPE e"]) {
  for (const statement of [
    `SELECT v FROM t WHERE ${expression}`,
    `UPDATE t SET v='changed' WHERE ${expression}`,
    `DELETE FROM t WHERE NOT (${expression})`,
  ]) {
    test(`invalid escape precedes NULL in ${statement}`, () => {
      const safe = new SqliteDatabase();
      const native = new sqlite.oo1.DB();
      try {
        const setup = "CREATE TABLE t(v,p,e); INSERT INTO t VALUES(NULL,'a','xx')";
        safe.exec(setup);
        native.exec(setup);
        assert.throws(() => native.exec(statement), error => String(error).includes(escapeError));
        assert.throws(() => safe.exec(statement), { message: `stepping, ${escapeError}` });
        assert.deepEqual(safe.exec("SELECT v,p,e FROM t")[0]!.rows, native.selectArrays("SELECT v,p,e FROM t"));
      } finally { native.close(); }
    });
  }
}
