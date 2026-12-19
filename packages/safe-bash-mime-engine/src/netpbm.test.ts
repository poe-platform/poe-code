import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// Binary Netpbm signatures and MIME spellings from file 5.45.
for (const [magic, kind] of [["P4", "bitmap"], ["P5", "greymap"], ["P6", "pixmap"]] as const) {
  test(`${magic} recognizes only a complete whitespace-delimited signature`, () => {
    for (const separator of [" ", "\t", "\f", "\r", "\n"]) {
      const bytes = Buffer.from(magic + separator);
      for (const complete of [true, false]) {
        assert.deepEqual(classify(bytes, complete), {
          description: `Netpbm image data, rawbits, ${kind}`,
          mime: `image/x-portable-${kind}`,
          encoding: "binary",
        });
      }
      assert.equal(sniffMimeType("/sample", bytes), `image/x-portable-${kind}`);
      assert.equal(classify(bytes, false, { parameters: { bytes: 2 } }).mime, "text/plain");
      assert.equal(classify(bytes, true, { exclude: new Set(["soft"]) }).mime, "text/plain");
    }
    for (const text of ["", "P", magic, magic + "x", magic + "0", magic + "\0", magic + "\v", "x" + magic + "\n"]) {
      assert.ok(!classify(Buffer.from(text), true).mime.startsWith("image/"), JSON.stringify(text));
    }
  });
}

test("a bitmap suffix does not classify unrelated text as Netpbm", () => {
  assert.equal(sniffMimeType("/sample.pbm", Buffer.from("ordinary text\n")), "text/plain");
});
