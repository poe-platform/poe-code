import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// Human description and MIME recorded with file/libmagic 5.45.
const bytes = Buffer.from("{\\rtf1\\ansi Hello}\n");

test("RTF content has the reference description, MIME and charset", () => {
  assert.deepEqual(classify(bytes, true), {
    description: "Rich Text Format data, version 1, ANSI",
    mime: "text/rtf", encoding: "us-ascii",
  });
  assert.equal(sniffMimeType("/sample", bytes), "text/rtf");
});

test("RTF recognition requires its leading header and respects inspection controls", () => {
  for (const text of ["ordinary text\n", "{\\rtf\n", "{\\rtfx Hello}\n", "prefix {\\rtf1\\ansi Hello}\n"]) {
    assert.equal(classify(Buffer.from(text), true).mime, "text/plain");
  }
  assert.equal(classify(bytes, true, { exclude: new Set(["soft"]) }).mime, "text/plain");
  assert.equal(classify(bytes, true, { exclude: new Set(["encoding"]) }).encoding, "binary");
  assert.equal(classify(bytes, true, { parameters: { bytes: 5 } }).mime, "text/plain");
  assert.equal(classify(bytes, true, { parameters: { encoding: 5 } }).mime, "text/plain");
});
