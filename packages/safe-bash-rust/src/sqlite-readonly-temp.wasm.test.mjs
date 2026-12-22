import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/readonly-temp-cases.json" with {type: "json"};

test(`Rust readonly main permits temporary schema writes`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const setup = await shell.exec("sqlite3 /db", {stdin: "CREATE TABLE t(v); INSERT INTO t VALUES(7); CREATE VIEW kept AS SELECT v FROM t; CREATE INDEX kept_ix ON t(v);"});
    assert.deepEqual([setup.exitCode, setup.stderr], [0, ""]);
    const before = await shell.exec("base64 /db");
    assert.equal(before.exitCode, 0);
    for (const item of cases) {
      const result = await shell.exec("sqlite3 -readonly /db", {stdin: item.sql});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.errors ? 1 : 0, item.stdout, "Error: attempt to write a readonly database\n".repeat(item.errors)], item.name);
      assert.deepEqual(await shell.exec("base64 /db"), before, item.name);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
