import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

test("native WASM wget requires an explicitly supplied HTTP capability", async () => {
  const shell = new RustWasmBash({ forceNative: true });
  try {
    const found = await shell.exec("command -v wget");
    assert.equal(found.exitCode, 0, found.stderr);
    assert.match(found.stdout, /wget/);
    const denied = await shell.exec("wget -q -O - http://127.0.0.1:8080/1024");
    assert.deepEqual([denied.exitCode, denied.stdout, denied.stderr], [4, "", ""]);
    const diagnostic = await shell.exec("wget -O - https://example.com/");
    assert.equal(diagnostic.exitCode, 4);
    assert.match(diagnostic.stderr, /transport/);
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
