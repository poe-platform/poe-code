import additionalCases from "../tests/fixtures/sqlite-concat.json" with { type: "json" };
import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/concat-cases.json" with { type: "json" };

test(`Rust sqlite concat preserves text bytes and nulls`, async () => {
  const shell = new RustWasmBash({ forceNative: true });
  try {
    for (const item of [...cases, ...additionalCases]) {
      const result = await shell.exec("sqlite3 :memory:", { stdin: item.input });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""], item.name);
    }
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
