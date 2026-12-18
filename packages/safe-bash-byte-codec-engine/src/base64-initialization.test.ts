import assert from "node:assert/strict";
import test from "node:test";
import {encodeBase64, encodeBase64Chunks} from "./index.js";

for (const streaming of [false, true]) {
  for (const allocation of ["output", "decoder"]) {
    test(`${streaming ? "streaming" : "synchronous"} Base64 closes its codec when ${allocation} initialization fails`, async t => {
      const bytes = Uint8Array.of(1, 2, 3), reason = new Error("injected initialization failure");
      assert.equal(encodeBase64(bytes), "AQID"); // Warm Wasm before injecting allocation failures.
      const register = t.mock.method(FinalizationRegistry.prototype, "register");
      const unregister = t.mock.method(FinalizationRegistry.prototype, "unregister");
      if (allocation === "output") {
        t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
          construct(target, args) {
            if (args.length === 1 && args[0] === (streaming ? 4096 : 65536)) throw reason;
            return Reflect.construct(target, args);
          },
        }));
      } else {
        t.mock.method(globalThis, "TextDecoder", new Proxy(TextDecoder, {
          construct() { throw reason; },
        }));
      }
      let pulls = 0;
      async function* source() { pulls++; yield bytes; }
      for (let attempt = 1; attempt <= 8; attempt++) {
        if (streaming) {
          await assert.rejects(encodeBase64Chunks(source(), new AbortController().signal).next(), error => error === reason);
        } else {
          assert.throws(() => encodeBase64(bytes), error => error === reason);
        }
        assert.equal(register.mock.callCount(), attempt);
        assert.equal(unregister.mock.callCount(), attempt);
        assert.equal(unregister.mock.calls[attempt - 1]!.arguments[0], register.mock.calls[attempt - 1]!.arguments[2]);
        assert.equal(unregister.mock.calls[attempt - 1]!.result, true);
        assert.equal(pulls, 0);
      }
    });
  }
}
