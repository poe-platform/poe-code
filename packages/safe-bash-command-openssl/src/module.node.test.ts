import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";

test("Node loads the packaged binary lazily and retries failed compilation", async t => {
  const expected = readFileSync(new URL("../dist/signatures.wasm", import.meta.url));
  const Module = WebAssembly.Module;
  const failure = new WebAssembly.CompileError("compilation failed");
  let compilations = 0;
  t.mock.method(WebAssembly, "Module", class extends Module {
    constructor(bytes: BufferSource) {
      assert.deepEqual(Buffer.from(bytes as Uint8Array), expected);
      if (++compilations === 1) throw failure;
      super(bytes);
    }
  });
  t.mock.method(globalThis, "atob", () => { throw new Error("Node must use the binary asset"); });
  const {loadWasm} = await import("./module.node.js");
  assert.equal(compilations, 0);
  assert.throws(() => loadWasm(), error => error === failure);
  const module = loadWasm();
  assert.ok(module instanceof Module);
  assert.equal(loadWasm(), module);
  assert.equal(compilations, 2);
});
