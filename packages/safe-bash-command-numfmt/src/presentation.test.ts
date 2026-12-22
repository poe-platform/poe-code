import assert from "node:assert/strict";
import test from "node:test";
import { byteText, textBytes } from "./presentation.js";

test("byte text preserves every byte across small and block boundaries in offset views", () => {
  for (const length of [0, 1, 63, 64, 65, 255, 4095, 4096, 4097, 8192, 16385]) {
    for (const alphabet of [128, 256]) {
      const bytes = Uint8Array.from({ length: length + 14 }, (_, index) => index % alphabet).subarray(7, 7 + length);
      const text = byteText(bytes);
      assert.equal(text, Buffer.from(bytes).toString("latin1"));
      assert.deepEqual(textBytes(text), bytes);
    }
  }
});
