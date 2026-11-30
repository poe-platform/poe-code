import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/json-arrow-operands-cases.json" with {type: "json"};

for (const c of cases) test(`Rust WASM JSON arrow operands and persistence: ${c.name}`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [sql, expected] of [[c.setup + c.query, c.stdout], [c.query, c.stdout]]) {
      const result = await shell.exec(`sqlite3 /db <<'SQL'\n${sql}\nSQL`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    }
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
