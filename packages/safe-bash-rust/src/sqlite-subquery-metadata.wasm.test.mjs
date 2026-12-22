import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/subquery-metadata-cases.json" with {type: "json"};

test(`Rust sqlite3 exposes scalar subquery metadata`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`sqlite3 ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.args.join(" "));
    }
    const circular = await shell.exec("sqlite3 :memory: 'CREATE VIEW v AS SELECT (SELECT x FROM v) AS x; PRAGMA table_info(v);'");
    assert.notEqual(circular.exitCode, 0);
    assert.match(circular.stderr, /view v is circularly defined/);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
