import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

test("Rust jq debug preserves separate streams and output budgets", async () => {
  const shell = createRustWasmBash({ forceNative: true });
  try {
    // Recorded jq 1.8.2 result; no reference executable or JS handlers.
    const result = await shell.exec("jq -c debug", { stdin: "1" });
    assert.deepEqual(
      [result.exitCode, result.stdout, result.stderr],
      [0, "1\n", '["DEBUG:",1]\n'],
    );
    assert.equal(shell._companion, null);
    await assert.rejects(
      shell.exec("jq -nc 'repeat(1 | debug) | empty'", {
        limits: { maxOutputBytes: 64 },
      }),
      /maxOutputBytes/,
    );
    const redirected = await shell.exec("jq -nc '1 | debug' 2>&1");
    assert.deepEqual(
      [redirected.exitCode, redirected.stdout, redirected.stderr],
      [0, '["DEBUG:",1]\n1\n', ""],
    );
  } finally {
    await shell.dispose();
  }
});
