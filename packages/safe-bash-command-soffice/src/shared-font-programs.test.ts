import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { decodeFont } from "@poe-code/document-fonts/decode";
import { calcFontData } from "./calc-font-data.js";
import { docxBoldUnicodeFontData } from "./docx-bold-unicode-font-data.js";
import { docxDejavuMonoFontData } from "./docx-dejavu-mono-font-data.js";

it("preserves every shared font program, including DejaVu Sans 2.35", () => {
  const faces = [calcFontData.Regular, calcFontData.Unicode, docxBoldUnicodeFontData,
    docxDejavuMonoFontData.Bold, docxDejavuMonoFontData.Italic, docxDejavuMonoFontData.BoldItalic];
  assert.deepEqual(faces.map(font => createHash("sha256").update(decodeFont(font)).digest("hex")), [
    "4659bc0c58c5028dd488ec928d41d9265db43d9b669fc14ca8b0832daca7b144",
    "3fdf69cabf06049ea70a00b5919340e2ce1e6d02b0cc3c4b44fb6801bd1e0d22",
    "5c1247acef7f2b8522a31742c76d6adcb5569bacc0be7ceaa4dc39dd252ce895",
    "3a3c502eeff669a231549e80df9f7c49de109bafe303170409e905d0b31a38fe",
    "3d7955616e69721f7edb8e1b7a580f8fbd7d737111c6b54266ddc1d9ef13202f",
    "a5251173370e30760e6919711dcd33e149d216ca4814eb74332bda03fcc7e834"
  ]);
});
