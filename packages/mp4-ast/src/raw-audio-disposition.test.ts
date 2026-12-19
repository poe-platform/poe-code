import assert from "node:assert/strict";
import { it } from "node:test";
import { allMediaAsts } from "./containers/adapters.js";
import { rawAudioAsts } from "./containers/raw-audio.js";
import { buildProbeResultFromDoc, probeMp4, serializeMp4 } from "./mp4.js";

// FFmpeg n7.0.2 pcmdec.c creates raw PCM streams without disposition flags.
for (const format of [...rawAudioAsts().map(ast => ast.id), "vidc"]) {
  it(`reports no default disposition for headerless ${format}`, () => {
    const ast = allMediaAsts().find(plugin => plugin.id === format)!;
    const probe = ast.probe(new Uint8Array(16), { decodeAudio: false, limits: { maxMemoryBytes: 0 } });
    assert.equal(probe.streams[0]!.disposition.default, 0);
  });
}

it("preserves raw PCM packet boundaries and timestamps without decoding audio", () => {
  const ast = rawAudioAsts().find(plugin => plugin.id === "s16le")!;
  const probe = ast.probe(new Uint8Array(8226), {
    decodeAudio: false, showPackets: true, showFrames: true,
    limits: { maxInputBytes: 8226, maxMemoryBytes: 0, maxSamplesPerTrack: 2, maxCpuMs: 1000 }
  });
  assert.equal(probe.streams[0]!.disposition.default, 0);
  assert.deepEqual(probe.packets!.map(packet => [packet.size, packet.pts]), [["8192", 0], ["34", 4096]]);
  assert.deepEqual(probe.frames!.map(frame => [frame.nb_samples, frame.pts]), [[4096, 0], [17, 4096]]);
});

it("keeps PCM playback enabled and honors explicit dispositions", () => {
  const ast = rawAudioAsts().find(plugin => plugin.id === "s16le")!;
  const bytes = new Uint8Array(8226);
  const doc = ast.parse(bytes);
  const track = doc.tracks[0]!;
  assert.equal(track.enabled, true);
  assert.equal(track.decodedAudio!.channelData[0]!.length, 4113);
  assert.equal(probeMp4(serializeMp4(doc, { format: "mov" })).streams[0]!.disposition.default, 1);
  const probe = buildProbeResultFromDoc({
    ...doc, tracks: [{ ...track, disposition: { default: 1, forced: 1 } }]
  }, bytes.length);
  assert.equal(probe.streams[0]!.disposition.default, 1);
  assert.equal(probe.streams[0]!.disposition.forced, 1);
});
