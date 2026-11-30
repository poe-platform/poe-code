import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/concat-operator-cases.json" with { type: "json" };

for (const item of cases) test(`Rust WASM sqlite concatenation operator: ${item.name}`, async () => {
  const shell = new RustWasmBash({ forceNative: true });
  try {
    const result = await shell.exec("sqlite3 :memory:", { stdin: item.input });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""]);
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
