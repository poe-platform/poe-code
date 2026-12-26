import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { RustWasmBash } from "./index.js";

test("Rust jq evaluates computed binding keys without a companion", async () => {
  const cases = JSON.parse(readFileSync(new URL("../tests/fixtures/jq-computed-binding.json", import.meta.url), "utf8"));
  const shell = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    for (const { input, filter, exit_code, stdout, stderr } of cases) {
      const result = await shell.exec(`printf %s '${input}' | jq -c '${filter}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [exit_code, stdout, stderr], filter);
      assert.equal(shell._companion, null);
    }
  } finally {
    await shell.dispose();
  }
});
