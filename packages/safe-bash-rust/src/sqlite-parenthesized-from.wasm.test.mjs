import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test(`Rust sqlite3 parenthesized table groups preserve rows`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const source of ["(a JOIN b ON a.n=b.n)", "(a JOIN b ON a.n=b.n) AS a"]) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: `CREATE TABLE a(n); INSERT INTO a VALUES(7); CREATE TABLE b(n); INSERT INTO b VALUES(7); SELECT a.n FROM ${source};`});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "7\n", ""]);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
