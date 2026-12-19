import assert from "node:assert/strict";
import { it } from "node:test";
import { rawAudioAsts } from "./containers/raw-audio.js";

// FFmpeg n7.0.2 copies packet byte positions to decoded PCM frames.
for (const [format, width] of [["u8", 1], ["s16le", 2], ["s24le", 3]] as const) {
  it(`reports physical ${format} frame positions without decoding PCM`, () => {
    const ast = rawAudioAsts().find(plugin => plugin.id === format)!;
    const bytes = new Uint8Array(16 + 4113 * width).subarray(16);
    const probe = ast.probe(bytes, {
      decodeAudio: false, showPackets: true, showFrames: true,
      limits: { maxInputBytes: bytes.length, maxMemoryBytes: 0, maxSamplesPerTrack: 2, maxCpuMs: 1000 }
    });
    assert.deepEqual(probe.packets!.map(packet => [packet.pos, packet.size, packet.pts, packet.duration]),
      [["0", String(4096 * width), 0, 4096], [String(4096 * width), String(17 * width), 4096, 17]]);
    assert.deepEqual(probe.frames!.map(frame => [frame.pkt_pos, frame.pkt_size, frame.pts, frame.nb_samples]),
      [["0", String(4096 * width), 0, 4096], [String(4096 * width), String(17 * width), 4096, 17]]);
  });
}
