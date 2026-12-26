import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { RustWasmBash } from "./index.js";

test("Rust jq preserves binding assignment paths without a companion", async () => {
  const cases = JSON.parse(readFileSync(new URL("../tests/fixtures/jq-binding-assignment.json", import.meta.url), "utf8"));
  const shell = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    for (const { input, filter, stdout } of cases) {
      const result = await shell.exec(`printf %s '${input}' | jq -c '${filter}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], filter);
      assert.equal(shell._companion, null);
    }
  } finally {
    await shell.dispose();
  }
});
