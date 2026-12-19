import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";

test("M4V uses the file 5.45 MIME type while MP4 retains video/mp4", () => {
  for (const [brand, mime] of [["M4V ", "video/x-m4v"], ["isom", "video/mp4"], ["mp41", "video/mp4"], ["mp42", "video/mp4"]] as const) {
    const bytes = Buffer.from("000000186674797069736f6d0000000069736f6d6d703432", "hex");
    bytes.write(brand, 8);
    for (const complete of [false, true]) {
      assert.deepEqual(classify(bytes, complete), {
        description: "ISO Media, MP4 video", mime, encoding: "binary",
      });
    }
  }
});
