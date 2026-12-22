import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test(`Rust sqlite rejects incomplete WITH clauses`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const sql of ["WITH", "WITH RECURSIVE", "WITH broken AS SELECT 1", "WITH c AS (SELECT 1)", "WITH c AS (SELECT 1),", "WITH c (SELECT 1) SELECT 2", "WITH c AS (SELECT 1 SELECT 2", "WITH c AS () SELECT 2"]) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: sql});
      assert.equal(result.exitCode, 1, sql);
      assert.equal(result.stdout, "", sql);
      assert.notEqual(result.stderr, "", sql);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
