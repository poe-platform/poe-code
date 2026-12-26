import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

// Recorded jq 1.8.2 expectations; no reference process runs here.
for (const [input, filter, stdout] of [
  ["null", "1 as $x | def f:.; f|.", "null\n"],
  ["3", "def f: .+1; def g: def h: .+100; f|h; g", "104\n"],
  ["3", "def f: .+1; def g: def g: .+100; g; g", "103\n"],
]) {
  test(`Rust jq local definition continuation: ${filter}`, async () => {
    const shell = await createRustWasmBash({ forceNative: true });
    try {
      const result = await shell.exec(`jq -c '${filter}' <<<'${input}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], filter);
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}
