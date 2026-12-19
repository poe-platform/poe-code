import assert from "node:assert/strict";
import { it } from "node:test";
import { auAst } from "./containers/au.js";

// Mono PCM s16be at 8000 Hz, with a 50-byte AU header.
// FFmpeg truncates the container bitrate; the stream stays at 128000 bit/s.
for (const [frames, bitrate] of [[12, "394666"], [16, "328000"]] as const) {
  it(`truncates AU container bitrate for ${frames} frames`, () => {
    const bytes = Buffer.alloc(50 + frames * 2);
    Buffer.from("2e736e6400000032000000180000000300001f4000000001", "hex").copy(bytes);
    bytes.writeUInt32BE(frames * 2, 8);
    const probe = auAst().probe(bytes);
    assert.equal(probe.format.size, String(bytes.length));
    assert.equal(probe.format.bit_rate, bitrate);
    assert.equal(probe.streams[0]!.bit_rate, "128000");
  });
}
