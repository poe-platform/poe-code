import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/int64-rowid-cases.json" with {type: "json"};

// Rust controls exercise exact rowids on its supported paths. Sequence-table writes
// and UPDATE of hidden aliases are separate Rust capabilities, unrelated to TS precision.
for (const item of cases.filter(item =>
  !["autoincrement", "sequence-delete", "alias-update"].includes(item.name)
)) test(`Rust sqlite3 int64 rowids: ${item.name}`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`sqlite3 ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.args.join(" "));
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
