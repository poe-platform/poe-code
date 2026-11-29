import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/trigger-catalog-cases.json" with {type: "json"};

for (const c of cases) test(`Rust sqlite3 trigger catalog: ${c.name}`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const result = await shell.exec("sqlite3 db", {stdin: c.input});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, c.stdout, ""]);
    const reopened = await shell.exec("sqlite3 db", {stdin: "SELECT name,tbl_name,rootpage,sql FROM sqlite_schema WHERE type='trigger' ORDER BY name; SELECT count(*) FROM sqlite_temp_schema WHERE type='trigger';"});
    assert.deepEqual([reopened.exitCode, reopened.stdout, reopened.stderr], [0, c.reopened, ""]);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
