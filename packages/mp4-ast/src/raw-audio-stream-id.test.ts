import assert from "node:assert/strict";
import { it } from "node:test";
import { allMediaAsts } from "./containers/adapters.js";
import { rawAudioAsts } from "./containers/raw-audio.js";
import { buildProbeResultFromDoc } from "./mp4.js";

for (const format of [...rawAudioAsts().map(ast => ast.id), "vidc"]) {
  it(`omits the synthetic ${format} stream ID without changing internal track identity`, () => {
    const ast = allMediaAsts().find(plugin => plugin.id === format)!;
    const bytes = new Uint8Array(16);
    const options = { decodeAudio: false, limits: { maxMemoryBytes: 0, maxCpuMs: 1000 } };
    assert.equal(ast.parse(bytes, options).tracks[0]!.id, 1);
    const stream = ast.probe(bytes, options).streams[0]!;
    assert.equal(stream.index, 0);
    assert.equal(stream.id, undefined);
  });
}

it("keeps raw PCM packet sizes and timestamps when omitting the public stream ID", () => {
  const ast = rawAudioAsts().find(plugin => plugin.id === "s16le")!;
  const bytes = new Uint8Array(8226);
  const options = {
    decodeAudio: false, showPackets: true, showFrames: true,
    limits: { maxInputBytes: 8226, maxMemoryBytes: 0, maxSamplesPerTrack: 2, maxCpuMs: 1000 }
  };
  const probe = ast.probe(bytes, options);
  assert.equal(probe.streams[0]!.index, 0);
  assert.equal(Object.hasOwn(JSON.parse(JSON.stringify(probe.streams[0])), "id"), false);
  assert.deepEqual(probe.packets!.map(packet => [packet.stream_index, packet.size, packet.pts]), [[0, "8192", 0], [0, "34", 4096]]);
  assert.deepEqual(probe.frames!.map(frame => [frame.stream_index, frame.nb_samples, frame.pts]), [[0, 4096, 0], [0, 17, 4096]]);

  // PCM inside a container advertising stream IDs still exposes its track ID.
  const doc = ast.parse(bytes, options);
  const mov = buildProbeResultFromDoc({ ...doc, containerFormat: "mov" }, bytes.length);
  assert.equal(mov.streams[0]!.id, "0x1");
});
