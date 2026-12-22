import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/json-remove-root-cases.json" with {type: "json"};

test(`Rust sqlite3 returns SQL NULL after removing the JSON root`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`sqlite3 ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.args.join(" "));
    }
    for (const path of ["'$'", "NULL"]) {
      const result = await shell.exec("sqlite3 -quote :memory:", {stdin: `SELECT json_remove('[1,2]',${path},abs(-9223372036854775808));`});
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /integer overflow/);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
