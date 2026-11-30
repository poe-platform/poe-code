import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/iif-condition-pairs-cases.json" with { type: "json" };

for (const item of cases) test(`public WASM SQLite IIF/IF: ${item.name}`, async () => {
  const shell = new RustWasmBash({ forceNative: true });
  try {
    const result = await shell.exec("sqlite3 :memory:", { stdin: item.setup + item.query });
    assert.equal(result.exitCode, item.error ? 1 : 0);
    assert.equal(result.stdout, item.stdout);
    if (item.error) assert.ok(result.stderr.includes(item.error), result.stderr);
    else assert.equal(result.stderr, "");
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
