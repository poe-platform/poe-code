import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test(`Rust sqlite missing FROM tables are errors`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const sql of ["SELECT * FROM absent;", "SELECT count(*) FROM absent;", "SELECT 1 FROM absent WHERE 0;", "SELECT * FROM (SELECT * FROM absent);", "CREATE TABLE present(x); SELECT * FROM present JOIN absent;", "CREATE VIEW v AS SELECT * FROM absent; SELECT * FROM v;"]) {
      const result = await shell.exec(`sqlite3 :memory: '${sql}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", "Error: no such table: absent\n"], sql);
    }
    for (const bail of [false, true]) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: `.bail ${bail ? "on" : "off"}\nSELECT * FROM absent;\n.print after\n`});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, bail ? "" : "after\n", "Error: no such table: absent\n"]);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
