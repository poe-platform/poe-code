import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

test("Rust jq maps object values without a TypeScript bridge", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const result = await shell.exec(`printf '{"a":1,"b":10}' | jq -c 'map(. + 1)'`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "[2,11]\n", ""]);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
