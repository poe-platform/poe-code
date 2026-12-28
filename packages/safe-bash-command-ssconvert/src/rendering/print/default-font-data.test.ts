import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { decodeFont } from "@poe-code/document-fonts/decode";
import { defaultFontData } from "./default-font-data.js";

it("preserves the exact shared DejaVu 2.37 faces used for PDF output", () => {
  const { DejaVuSans: sans, DejaVuSansMono: mono } = defaultFontData;
  expect([sans.Regular, sans.Bold, mono.Bold, mono.Italic, mono.BoldItalic]
    .map(font => createHash("sha256").update(decodeFont(font)).digest("hex"))).toEqual([
      "ae7b7855e115a5966d8b1b3f80f254ccc117ec86f9965e202ee2940453837280",
      "5c1247acef7f2b8522a31742c76d6adcb5569bacc0be7ceaa4dc39dd252ce895",
      "3a3c502eeff669a231549e80df9f7c49de109bafe303170409e905d0b31a38fe",
      "3d7955616e69721f7edb8e1b7a580f8fbd7d737111c6b54266ddc1d9ef13202f",
      "a5251173370e30760e6919711dcd33e149d216ca4814eb74332bda03fcc7e834"
    ]);
});
