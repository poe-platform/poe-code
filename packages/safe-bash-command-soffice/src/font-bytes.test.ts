import assert from "node:assert/strict";
import { it } from "node:test";
import { decodeFontBytes } from "./font-bytes.js";

it("decodes every byte and padding length without a character-array copy", () => {
  const original = Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64");
  try {
    Object.defineProperty(Uint8Array, "fromBase64", {value: undefined, configurable: true});
    for (const length of [0, 1, 2, 3, 256]) {
      const bytes = Uint8Array.from({length}, (_, i) => i);
      assert.deepEqual(decodeFontBytes(btoa(String.fromCharCode(...bytes))), bytes);
    }
  } finally {
    if (original) Object.defineProperty(Uint8Array, "fromBase64", original);
    else Reflect.deleteProperty(Uint8Array, "fromBase64");
  }
});

it("uses the platform byte decoder when available", () => {
  const original = Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64");
  const expected = Uint8Array.of(0, 128, 255);
  try {
    Object.defineProperty(Uint8Array, "fromBase64", {configurable: true, value(encoded: string) {
      assert.equal(encoded, "AID/");
      return expected;
    }});
    assert.equal(decodeFontBytes("AID/"), expected);
  } finally {
    if (original) Object.defineProperty(Uint8Array, "fromBase64", original);
    else Reflect.deleteProperty(Uint8Array, "fromBase64");
  }
});
