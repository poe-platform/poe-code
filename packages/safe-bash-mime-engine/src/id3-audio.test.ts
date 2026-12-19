import assert from "node:assert/strict";
import { test } from "node:test";
import { sniffMimeType } from "./index.js";

// Compact prefixes from ffmpeg's audio-ast/id3-prefix-{id3only,v3,v4}.flac.
// FFprobe WASM identifies the extensionless originals as mono FLAC.
const tagBody = Buffer.concat([
  Buffer.from("54495432000000100000004669656c64207265636f7264696e675450453100000004000000416461", "hex"),
  Buffer.alloc(120),
]);

for (const [name, header, audio] of [
  ["ID3-only metadata", "49443303000000000120", "664c6143800000220240"],
  ["ID3v2.3", "49443303000000000120", "664c6143000000220240"],
  ["ID3v2.4", "49443304000000000120", "664c6143000000220240"],
] as const) {
  test(`sniffMimeType recognizes FLAC after ${name}`, () => {
    const bytes = Buffer.concat([Buffer.from(header, "hex"), tagBody, Buffer.from(audio, "hex")]);
    assert.equal(bytes.indexOf("fLaC"), 170);
    const original = Buffer.from(bytes);
    for (const path of ["/input", "/input.flac", "/input.txt"]) {
      assert.equal(sniffMimeType(path, bytes), "audio/flac");
    }
    assert.deepEqual(bytes, original);
  });
}

test("ID3 prefix handling shares the audio offset for FLAC and AAC and preserves MP3", () => {
  for (const [audio, mime] of [
    ["664c6143", "audio/flac"],
    ["fff15080011ffc0000", "audio/aac"],
    ["fffb9000", "audio/mpeg"],
  ] as const) {
    const payload = Buffer.from(audio, "hex");
    assert.equal(sniffMimeType("/input", payload), mime);
    for (const header of ["49443302000000000000", "49443303000000000000", "49443304000000000000"]) {
      assert.equal(sniffMimeType("/input", Buffer.concat([Buffer.from(header, "hex"), payload])), mime);
    }
    const footer = Buffer.from("33444904001000000000", "hex");
    const bytes = Buffer.concat([Buffer.from("49443304001000000000", "hex"), footer, payload]);
    assert.equal(sniffMimeType("/input", bytes), mime);
    assert.equal(sniffMimeType("/input", bytes.subarray(0, 20)), "audio/mpeg");
  }
});

test("invalid or incomplete ID3 prefixes retain the MP3 fallback without scanning for FLAC", () => {
  for (const header of [
    "494433", // Incomplete header.
    "49443303000000000120", // Declared body exceeds the sample.
    "4944330300007f7f7f7f", // Maximum synchsafe length.
    "49443303000000000080", // Not a synchsafe length.
    "49443305000000000000", // Unsupported version.
    "49443303ff0000000000", // Invalid revision.
    "49443304001000000000", // Missing v2.4 footer.
  ]) {
    assert.equal(sniffMimeType("/input", Buffer.concat([Buffer.from(header, "hex"), Buffer.from("fLaC")])), "audio/mpeg", header);
  }
  // A signature inside tag metadata must not be treated as the audio payload.
  assert.equal(sniffMimeType("/input", Buffer.from("49443303000000000004664c6143fffb9000", "hex")), "audio/mpeg");
  assert.equal(sniffMimeType("/input", Buffer.from("49443303000000000000664c61", "hex")), "audio/mpeg");
});
