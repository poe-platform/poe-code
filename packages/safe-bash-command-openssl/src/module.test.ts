import assert from "node:assert/strict";
import {test} from "node:test";
import {wasmBase64} from "../dist/wasm.js";

for (const direct of [true, false]) {
  test(`lazy Wasm decoding with ${direct ? "fromBase64" : "atob fallback"}`, async t => {
    const original = Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64");
    t.after(() => {
      if (original) Object.defineProperty(Uint8Array, "fromBase64", original);
      else Reflect.deleteProperty(Uint8Array, "fromBase64");
    });
    const expected = Buffer.from(wasmBase64, "base64");
    let decodes = 0;
    Object.defineProperty(Uint8Array, "fromBase64", {
      configurable: true,
      value: direct ? (encoded: string) => {
        assert.equal(encoded, wasmBase64);
        decodes++;
        return new Uint8Array(expected);
      } : undefined
    });
    const atob = t.mock.method(globalThis, "atob");
    const Module = WebAssembly.Module;
    const failure = new WebAssembly.CompileError("compilation failed");
    let compilations = 0;
    t.mock.method(WebAssembly, "Module", class extends Module {
      constructor(bytes: BufferSource) {
        assert.ok(bytes instanceof Uint8Array);
        assert.deepEqual(Buffer.from(bytes), expected);
        if (++compilations === 1) throw failure;
        super(bytes);
      }
    });
    const {loadWasm} = await import(new URL(`./module.ts?direct=${direct}`, import.meta.url).href);
    assert.equal(compilations, 0);
    assert.equal(decodes, 0);
    assert.equal(atob.mock.callCount(), 0);
    t.mock.method(Uint8Array, "from", () => {
      throw new Error("Wasm decoding must not allocate a character iterator");
    });

    assert.throws(() => loadWasm(), error => error === failure);
    const module = loadWasm();
    assert.ok(module instanceof Module);
    assert.equal(loadWasm(), module);
    assert.equal(compilations, 2);
    assert.equal(decodes, direct ? 2 : 0);
    assert.equal(atob.mock.callCount(), direct ? 0 : 2);
  });
}
