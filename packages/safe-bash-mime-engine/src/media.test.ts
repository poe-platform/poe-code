import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// ADTS AAC-LC, IFF/RIFF form headers, and EBML DocType elements.
const cases = [
  ["fff15080011ffc0000", "audio/aac", "AAC audio"],
  ["464f524d0000000441494646", "audio/aiff", "AIFF audio"],
  ["464f524d0000000441494643", "audio/aiff", "AIFF-C audio"],
  ["524946460400000041564920", "video/x-msvideo", "RIFF AVI video"],
  ["1a45dfa3874282847765626d", "video/webm", "WebM video"],
  ["1a45dfa38b4282886d6174726f736b61", "video/x-matroska", "Matroska video"],
] as const;

for (const [hex, mime, description] of cases) {
  test(`classify recognizes ${description} like MIME sniffing`, () => {
    const bytes = Buffer.from(hex, "hex");
    assert.equal(sniffMimeType("unknown", bytes), mime);
    for (const complete of [true, false]) {
      assert.deepEqual(classify(bytes, complete), { description, mime, encoding: "binary" });
    }
    assert.equal(bytes.toString("hex"), hex);
  });
}

test("media classification rejects incomplete and invalid headers", () => {
  for (const hex of [
    "fff15080011f", // Short ADTS header.
    "fff13c80011ffc", // Reserved frequency index.
    "fff15080001ffc", // Frame shorter than its header.
    "464f524d0000000341494646", // Invalid IFF size.
    "524946460300000041564920", // Invalid RIFF size.
    "1a45dfa387428284776562", // Truncated DocType.
    "1a45dfa3874282846e6f7065", // Unknown DocType.
  ]) assert.equal(classify(Buffer.from(hex, "hex"), true).mime, "application/octet-stream", hex);
  assert.equal(classify(Buffer.from("524946460400000057415645", "hex"), true).mime, "audio/x-wav");
});
