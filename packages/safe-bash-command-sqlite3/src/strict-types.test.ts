import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { SqliteDatabase } from "./engine.js";
import { createSqlite3Command } from "./index.js";
import cases from "./strict-types-cases.json" with { type: "json" };

// SQLite 3.45.0 audit expectations, also checked ad hoc with 3.45.1.
// Maintained tests replay these results without invoking native SQLite.
for (const item of cases) {
  for (const alter of [false, true]) {
    const declaration = alter ? `ALTER TABLE t ADD COLUMN x ${item.type};` : `CREATE TABLE t(x ${item.type}) STRICT;`;
    test(`STRICT ${alter ? "ADD" : "CREATE"} type ${JSON.stringify(item.type)}`, async () => {
      const db = new SqliteDatabase();
      const setup = alter ? "CREATE TABLE t(a ANY) STRICT; INSERT INTO t VALUES('kept');" : "";
      db.exec(setup);
      const before = db.serializeToBytes();
      const error = item.error && `${alter ? "error in table t after add column: " : ""}${item.error}`;
      if (error) {
        assert.throws(() => db.exec(declaration), { message: `in prepare, ${error}` });
        assert.deepEqual(db.serializeToBytes(), before);
        if (alter) assert.deepEqual(db.exec("SELECT * FROM t;")[0]!.rows, [["kept"]]);
      } else {
        db.exec(declaration);
        assert.equal(db.exec("PRAGMA table_info(t);")[0]!.rows.length, alter ? 2 : 1);
      }
      let stdout = "", stderr = "";
      const result = await createSqlite3Command().execute({
        command: "sqlite3", ...createCommandArguments([":memory:", setup + declaration]),
        cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual([result.exitCode, stdout, stderr], [error ? 1 : 0, "", error ? `Error: in prepare, ${error}\n` : ""]);
    });
  }
  test(`ordinary table accepts type ${JSON.stringify(item.type)}`, () => {
    const db = new SqliteDatabase();
    db.exec(`CREATE TABLE t(x ${item.type}); ALTER TABLE t ADD COLUMN y ${item.type};`);
    assert.equal(db.exec("PRAGMA table_info(t);")[0]!.rows.length, 2);
  });
}
