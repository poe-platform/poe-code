import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {SqliteDatabase} from "./engine.js";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";

for (const sync of [false, true]) {
  for (const begin of ["", "BEGIN;"]) {
    const commit = begin ? "COMMIT;" : "";
    for (const {name, sql, rows} of [
      {name: "open duplicate", sql: "SAVEPOINT s; INSERT INTO t VALUES(1); SAVEPOINT s; INSERT INTO t VALUES(2); RELEASE s;", rows: []},
      {name: "open distinct", sql: "SAVEPOINT s; INSERT INTO t VALUES(1); SAVEPOINT nested; INSERT INTO t VALUES(2); RELEASE nested;", rows: []},
      {name: "released outer", sql: "SAVEPOINT s; INSERT INTO t VALUES(1); RELEASE s;", rows: begin ? [] : [1]},
      {name: "released duplicates", sql: "SAVEPOINT s; INSERT INTO t VALUES(1); SAVEPOINT s; INSERT INTO t VALUES(2); RELEASE s; RELEASE s;", rows: begin ? [] : [1, 2]},
      {name: "rollback latest duplicate", sql: `SAVEPOINT s; INSERT INTO t VALUES(1); SAVEPOINT S; INSERT INTO t VALUES(2); ROLLBACK TO s; RELEASE s; RELEASE s; ${commit}`, rows: [1]},
      {name: "rollback outer after inner release", sql: `SAVEPOINT s; INSERT INTO t VALUES(1); SAVEPOINT s; INSERT INTO t VALUES(2); RELEASE s; ROLLBACK TO s; INSERT INTO t VALUES(3); RELEASE s; ${commit}`, rows: [3]},
      {name: "repeat rollback target", sql: `SAVEPOINT s; INSERT INTO t VALUES(1); SAVEPOINT nested; INSERT INTO t VALUES(2); ROLLBACK TO SAVEPOINT s; INSERT INTO t VALUES(3); ROLLBACK TO s; INSERT INTO t VALUES(4); RELEASE SAVEPOINT s; ${commit}`, rows: [4]},
      {name: "release discards nested", sql: `SAVEPOINT s; INSERT INTO t VALUES(1); SAVEPOINT nested; INSERT INTO t VALUES(2); RELEASE s; ${commit}`, rows: [1, 2]},
      {name: "full rollback uses outermost duplicate", sql: "SAVEPOINT s; INSERT INTO t VALUES(1); SAVEPOINT s; INSERT INTO t VALUES(2); ROLLBACK; INSERT INTO t VALUES(3);", rows: [3]},
    ]) {
      test(`savepoint persistence: ${name}, ${begin || "implicit"}, sync=${sync}`, async () => {
        const fs = createMemoryFuseFileSystem();
        const files = new Map<string, Uint8Array>();
        async function run(sql: string) {
          const args = ["-json", "/data.db", sql];
          if (sync) return evalSyncSqlite3(undefined, args, path => files.get(path), (path, bytes) => {
            files.set(path, bytes);
            return true;
          });
          let stdout = "", stderr = "";
          const result = await createSqlite3Command().execute({
            command: "sqlite3", ...createCommandArguments(args), cwd: "/", env: {}, fs,
            stdin: toByteSource(""), signal: new AbortController().signal,
            stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
            stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          return stdout;
        }
        try {
          assert.equal(await run("CREATE TABLE t(a);"), "");
          assert.equal(await run(begin + sql), "");
          const output = await run("SELECT a FROM t ORDER BY a;");
          assert.deepEqual(output === "" ? [] : JSON.parse(output!), rows.map(a => ({a})));
        } finally {
          await fs.destroy();
        }
      });
    }
  }

  for (const begin of ["", "BEGIN"]) {
    for (const operation of ["ROLLBACK TO outer", "RELEASE outer"]) {
      test(`savepoint discards nested names: ${operation}, ${begin || "implicit"}, sync=${sync}`, async () => {
        const db = new SqliteDatabase();
        const execute = async (sql: string) => sync
          ? db.executeStatement(sql)
          : db.executeStatementAsync(sql, new AbortController().signal);
        for (const sql of ["CREATE TABLE t(a)", begin, "SAVEPOINT outer", "INSERT INTO t VALUES(1)",
          "SAVEPOINT inner", "INSERT INTO t VALUES(2)", operation]) {
          if (sql) await execute(sql);
        }
        for (const missing of ["inner", "nonexistent"]) {
          for (const command of ["RELEASE", "ROLLBACK TO"]) {
            await assert.rejects(execute(`${command} ${missing}`), {message: `no such savepoint: ${missing}`});
          }
        }
        if (operation.startsWith("ROLLBACK")) {
          await execute("INSERT INTO t VALUES(3)");
          await execute("ROLLBACK TO outer");
          await execute("INSERT INTO t VALUES(4)");
          await execute("RELEASE outer");
        }
        assert.equal(db.inTransaction, Boolean(begin));
        if (begin) await execute("COMMIT");
        const reopened = new SqliteDatabase();
        reopened.loadFromBytes(db.serializeToBytes());
        assert.deepEqual(reopened.exec("SELECT a FROM t ORDER BY a")[0]!.rows,
          operation.startsWith("ROLLBACK") ? [[4]] : [[1], [2]]);
      });
    }
  }
}
