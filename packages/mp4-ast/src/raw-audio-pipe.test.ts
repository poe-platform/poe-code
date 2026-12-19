import assert from "node:assert/strict";
import { it } from "node:test";
import { rawAudioAsts } from "./containers/raw-audio.js";

// FFmpeg n7.0.2 estimates raw PCM duration only when avio_size is known.
for (const seekable of [false, true]) {
  it(`preserves raw PCM records with seekable=${seekable}`, () => {
    const bytes = new Uint8Array(8226); // 4113 mono s16le samples at 44100 Hz.
    const probe = rawAudioAsts().find(plugin => plugin.id === "s16le")!.probe(bytes, {
      seekable, decodeAudio: false, showPackets: true, showFrames: true,
      limits: { maxInputBytes: bytes.length, maxMemoryBytes: 0, maxSamplesPerTrack: 2, maxCpuMs: 1000 }
    });
    assert.equal(probe.format.size, seekable ? "8226" : undefined);
    assert.equal(probe.format.duration, seekable ? "0.093265" : undefined);
    assert.equal(probe.streams[0]!.duration_ts, seekable ? 4113 : undefined);
    assert.equal(probe.streams[0]!.duration, seekable ? "0.093265" : undefined);
    assert.equal(probe.format.bit_rate, seekable ? "705602" : "705600");
    assert.equal(probe.streams[0]!.bit_rate, "705600");
    assert.equal(probe.streams[0]!.nb_read_packets, "2");
    assert.equal(probe.streams[0]!.nb_read_frames, "2");
    assert.deepEqual(probe.packets!.map(packet => [packet.size, packet.pts, packet.duration]),
      [["8192", 0, 4096], ["34", 4096, 17]]);
    assert.deepEqual(probe.frames!.map(frame => [frame.pts, frame.nb_samples]), [[0, 4096], [4096, 17]]);
  });
}
