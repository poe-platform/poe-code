import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// Description and MIME recorded with file/libmagic 5.45.
const bytes = Buffer.from("%!PS-Adobe-3.0\n%%Pages: 0\n%%EOF\n");

test("PostScript content reports the recorded description, MIME and charset", () => {
  assert.deepEqual(classify(bytes, true), {
    description: "PostScript document text conforming DSC level 3.0",
    mime: "application/postscript", encoding: "us-ascii",
  });
  assert.equal(sniffMimeType("/a", bytes), "application/postscript");
});

test("PostScript detection requires the header and respects classification limits", () => {
  for (const text of ["ordinary text\n", " %!PS-Adobe-3.0\n", "%!PS-Adobe-3.\n"]) {
    assert.equal(sniffMimeType("/a.ps", Buffer.from(text)), "text/plain");
  }
  for (const options of [
    { parameters: { bytes: 13 } },
    { parameters: { encoding: 13 } },
    { parameters: { regex: 13 } },
    { exclude: new Set(["soft"]) },
  ]) {
    assert.equal(classify(bytes, true, options).mime, "text/plain");
  }
  assert.equal(classify(bytes, true, { parameters: { bytes: 14 } }).mime, "application/postscript");
});
