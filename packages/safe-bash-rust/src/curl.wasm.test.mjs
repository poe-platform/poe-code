import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

test("native WASM curl fails closed without a supplied HTTP transport", async () => {
  const shell = new RustWasmBash({ forceNative: true });
  try {
    const result = await shell.exec("curl -fsS http://127.0.0.1:8080/1024");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
      7, "", "curl: (7) no HTTP transport supplied\n",
    ]);
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
