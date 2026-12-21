import assert from "node:assert/strict";
import { it } from "node:test";
import { gifAst } from "./containers/adapters.js";
import fixtures from "./fixtures/gif-frame-positions.json" with { type: "json" };

// Recorded FFprobe 7.0.2 output, including packet sizes, key flags and timing.
for (const { name, hex, frames } of fixtures) {
  it(`retains original GIF frame packet positions for ${name}`, () => {
    // The input is a view: offsets must be relative to the GIF, not its buffer.
    const storage = new Uint8Array(hex.length / 2 + 23);
    storage.set(Buffer.from(hex, "hex"), 23);
    const bytes = storage.subarray(23);
    const result = gifAst().probe(bytes, { showPackets: true, showFrames: true });
    assert.deepEqual(result.frames!.map(({ key_frame, pts, duration, pkt_pos, pkt_size }) =>
      ({ key_frame, pts, duration, pkt_pos, pkt_size })), frames);
    assert.deepEqual(result.packets!.map(({ pos, size }) => ({ pos, size })),
      frames.map(({ pkt_pos, pkt_size }) => ({ pos: pkt_pos, size: pkt_size })));
  });
}
