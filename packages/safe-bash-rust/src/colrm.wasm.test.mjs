import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

test("native WASM colrm dispatch, byte streams, and validation", async () => {
  const shell = new RustWasmBash({ forceNative: true });
  try {
    for (const command of ["command -v colrm", "which colrm"]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(result.stdout.includes("colrm"));
    }
    const result = await shell.exec("colrm 2 4", {
      stdin: { async *[Symbol.asyncIterator]() {
        for (const byte of Buffer.from("aé界z\na\tZ\n")) yield Uint8Array.of(byte);
      } },
    });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "az\na    Z\n", ""]);
    for (const command of ["colrm bad", "colrm --help"]) {
      const result = await shell.exec(command, {
        stdin: { [Symbol.asyncIterator]() { return { next() { assert.fail("read input before validating operands"); } }; } },
      });
      assert.equal(result.exitCode, command.endsWith("--help") ? 0 : 1);
    }
    const invalid = await shell.exec("colrm 2", { stdin: Uint8Array.of(97, 98, 255, 10) });
    assert.deepEqual([invalid.exitCode, invalid.stdout], [1, "a"]);
    assert.ok(invalid.stderr.includes("UTF-8"));
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
