import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(readFileSync(new URL("../../safe-bash-command-sqlite3/src/fail-rows-cases.json", import.meta.url), "utf8"));

test("Rust sqlite FAIL preserves prior rows", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.name);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

test("Rust sqlite FAIL writes survive reopening", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    assert.equal((await shell.exec("sqlite3 /fail.db 'CREATE TABLE t(x UNIQUE); INSERT INTO t VALUES(1);'")).exitCode, 0);
    const failed = await shell.exec("sqlite3 /fail.db 'INSERT OR FAIL INTO t VALUES(2),(1) RETURNING x;'");
    assert.notEqual(failed.exitCode, 0);
    assert.equal(failed.stdout, "");
    const reopened = await shell.exec("sqlite3 /fail.db 'SELECT rowid,x FROM t ORDER BY rowid;'");
    assert.deepEqual([reopened.exitCode, reopened.stdout, reopened.stderr], [0, "1|1\n2|2\n", ""]);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
