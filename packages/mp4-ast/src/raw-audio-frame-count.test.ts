import assert from "node:assert/strict";
import { it } from "node:test";
import { rawAudioAsts } from "./containers/raw-audio.js";

it("keeps raw PCM packet counts separate from unknown declared frame counts", () => {
  const ast = rawAudioAsts().find(plugin => plugin.id === "s16le")!;
  const probe = ast.probe(new Uint8Array(8226), {
    decodeAudio: false, showPackets: true, showFrames: true,
    limits: { maxInputBytes: 8226, maxMemoryBytes: 0, maxSamplesPerTrack: 2, maxCpuMs: 1000 }
  });
  assert.equal(probe.streams[0]!.nb_frames, undefined);
  assert.equal(probe.streams[0]!.nb_read_frames, "2");
  assert.equal(probe.streams[0]!.nb_read_packets, "2");
  assert.deepEqual(probe.packets!.map(packet => [packet.size, packet.pts]), [["8192", 0], ["34", 4096]]);
  assert.deepEqual(probe.frames!.map(frame => [frame.nb_samples, frame.pts]), [[4096, 0], [17, 4096]]);
});
