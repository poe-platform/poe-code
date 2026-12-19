import assert from "node:assert/strict";
import { test } from "node:test";
import { sniffMimeType } from "./index.js";

// Recorded prefixes through the first frame header from ffmpeg fixtures
// adts-metadata-id3.aac and copy-tagged.mp3; no audio payload is needed.
const aac = Buffer.from(
  "4944330400000000012954585858000000120000036d616a6f725f6272616e64004d34412000" +
  "54585858000000130000036d696e6f725f76657273696f6e0035313200545858580000002000" +
  "0003636f6d70617469626c655f6272616e6473004d34412069736f6d69736f32005450453100" +
  "000007000003416c6963650054495432000000090000034d656574696e670054535345000000" +
  "0e0000034c61766636312e312e3130300000000000000000000000fff14c4023bffc", "hex",
);
const mp3 = Buffer.from(
  "4944330400000000005f54495432000000090000034d656574696e6700545045310000000700" +
  "0003416c69636500545858580000000f000003636f6d6d656e74004472616674005453534500" +
  "00000e0000034c61766636332e312e3130310000000000000000000000fffb40c0000000", "hex",
);

test("sniffMimeType identifies AAC after ID3 and preserves tagged and bare MP3", () => {
  for (const [bytes, mime] of [
    [aac, "audio/aac"], [aac.subarray(179), "audio/aac"],
    [mp3, "audio/mpeg"], [mp3.subarray(105), "audio/mpeg"],
  ] as const) {
    for (const path of ["/input", "/input.aac", "/input.txt"]) {
      assert.equal(sniffMimeType(path, bytes), mime, path);
    }
  }
});

test("sniffMimeType skips ID3v2 sizes and the optional v2.4 footer in byte views", () => {
  for (const header of [
    "49443302000000000000", "49443303000000000000", "49443304000000000000",
    "4944330400100000000033444904001000000000",
  ]) {
    const bytes = Buffer.from("ffff" + header + "fff14c4023bffc", "hex");
    assert.equal(sniffMimeType("/input", new Uint8Array(bytes.buffer, bytes.byteOffset + 2, bytes.length - 2)), "audio/aac");
  }
});

test("sniffMimeType preserves ID3 fallback for invalid, truncated and non-AAC data", () => {
  for (const hex of [
    "494433", // Incomplete ID3 header.
    "49443304000000000001fff14c4023bffc", // AAC signature inside metadata.
    "4944330400007f7f7f7ffff14c4023bffc", // Declared size exceeds available bytes.
    "49443304000080000000fff14c4023bffc", // Invalid synchsafe size.
    "49443305000000000000fff14c4023bffc", // Unsupported ID3 version.
    "49443304ff0000000000fff14c4023bffc", // Invalid revision.
    "49443304000000000000ff", // Incomplete audio signature.
    "49443304000000000000", // No audio payload.
  ]) assert.equal(sniffMimeType("/input", Buffer.from(hex, "hex")), "audio/mpeg", hex);
});
