import assert from "node:assert/strict";
import test from "node:test";
import { RustDeflater, RustInflater } from "safe-bash-byte-codec-engine";
import { evalSyncCompression } from "./sync.js";

for (const decompress of [false, true]) {
  test(`synchronous gzip ${decompress ? "decoding" : "encoding"} closes its codec when output allocation fails`, t => {
    const plain = Uint8Array.of(65);
    const compressed = evalSyncCompression("gzip", plain, ["-c"]);
    assert.ok(compressed);
    assert.deepEqual(evalSyncCompression("gzip", compressed, ["-dc"]), plain);
    const input = decompress ? compressed : plain;
    const prototype = decompress ? RustInflater.prototype : RustDeflater.prototype;
    const register = t.mock.method(FinalizationRegistry.prototype, "register");
    const unregister = t.mock.method(FinalizationRegistry.prototype, "unregister");
    const close = t.mock.method(prototype, "close");
    const push = t.mock.method(prototype, "push");
    const readFile = t.mock.fn(() => input);
    let failures = 0;
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        if (args.length === 1 && args[0] === 131073) {
          failures++;
          throw new Error("injected output allocation failure");
        }
        return Reflect.construct(target, args);
      },
    }));
    for (let attempt = 1; attempt <= 8; attempt++) {
      assert.equal(evalSyncCompression("gzip", input, [decompress ? "-dc" : "-c", "-", "later"], readFile), undefined);
      assert.equal(failures, attempt);
      assert.equal(register.mock.callCount(), attempt);
      assert.equal(close.mock.callCount(), attempt);
      assert.equal(close.mock.calls[attempt - 1]!.this, register.mock.calls[attempt - 1]!.arguments[2]);
      assert.equal(unregister.mock.callCount(), attempt);
      assert.equal(unregister.mock.calls[attempt - 1]!.result, true);
      assert.equal(push.mock.callCount(), 0);
      assert.equal(readFile.mock.callCount(), 0);
    }
  });
}
