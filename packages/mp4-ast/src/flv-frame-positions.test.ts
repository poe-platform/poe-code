import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { probeFlv } from "./index.js";
import expected from "./fixtures/flv-frame-positions.json" with { type: "json" };

// Recorded FFprobe 5.1.4 frame rows, including every audio tag and excluding AAC configuration.
for (const [file, frames] of Object.entries(expected)) {
  it(`reports physical tag positions for every decoded audio frame in ${file}`, () => {
    const bytes = new Uint8Array(readFileSync(new URL(`./fixtures/${file}`, import.meta.url)));
    const result = probeFlv(bytes, { showFrames: true, showPackets: true });
    const actual = result.frames!.filter(frame => frame.media_type === "audio");
    assert.deepEqual(actual.map(({ pkt_pos, pkt_size }) => ({ pkt_pos, pkt_size })), frames);
    const packets = result.packets!.filter(packet => packet.codec_type === "audio");
    assert.deepEqual(actual.map(frame => [frame.pts, frame.pkt_dts, frame.pkt_duration]),
      packets.map(packet => [packet.pts, packet.dts, packet.duration]));
    assert.equal(result.streams!.find(stream => stream.codec_type === "audio")!.time_base, "1/1000");
  });
}
