import assert from "node:assert/strict";
import test from "node:test";
import { parseAudio } from "../src/audio-ast.js";

test("bundled Audio AST inspects native PCM16 VOC and rejects an incomplete initial block", () => {
  // Native SoX 14.4.2: 100 mono frames at 8000 Hz, with an eight-byte short block size.
  const bytes = Buffer.from("Q3JlYXRpdmUgVm9pY2UgRmlsZRoaAAoBKREJzAAAQB8AABABBAAAAAAAAADMB4UPFhdsHnQlHCxUMgs4Mj29QaBF0EhHS/xM7U0XTnlNFEzuSQlHcEMpP0I6xTTBLkYoYyErGrASBgs/A3H7rvMK7Jnkbt2c1jPQRcrgxBPA6bttuKi1orNfsuKxLbI/sxa1rLf7uvu+ocPiyK/O+9S028viLOrF8YP5UAEaCc4QVhigH5omMC1TM/M4AT5wQjZGR0meSzNNAk4KTktNxUt+SXtGw0JhPl85yzOyLSQnMiDtGGkRuQnvASH6YvLF6l/jQtwA", "base64");
  for (const corrected of [false, true]) {
    if (corrected) bytes.writeUIntLE(212, 27, 3);
    const audio = parseAudio(bytes, { filename: "in.voc" });
    assert.equal(audio.format, "voc");
    assert.equal(audio.streams[0]?.sampleRate, 8000);
    assert.equal(audio.streams[0]?.channels, 1);
    assert.equal(audio.streams[0]?.samples, 0);
    assert.throws(() => parseAudio(bytes.subarray(0, 41)), /Truncated/);
  }
});
