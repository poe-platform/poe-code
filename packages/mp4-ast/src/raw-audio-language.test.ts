import assert from "node:assert/strict";
import { it } from "node:test";
import { allMediaAsts } from "./containers/adapters.js";
import { rawAudioAsts } from "./containers/raw-audio.js";
import { probeMp4, serializeMp4 } from "./mp4.js";

const plugins = allMediaAsts();

// FFmpeg n7.0.2 pcmdec.c creates a stream without language metadata.
for (const format of [...rawAudioAsts().map(plugin => plugin.id), "vidc"]) {
  it(`omits invented language metadata for headerless ${format}`, () => {
    const plugin = plugins.find(plugin => plugin.id === format)!;
    const probe = plugin.probe(new Uint8Array(16), {
      decodeAudio: false, limits: { maxMemoryBytes: 0 }
    });
    assert.deepEqual(probe.streams[0]!.tags, {});
  });
}

it("preserves raw PCM packet boundaries under metadata resource limits", () => {
  const plugin = plugins.find(plugin => plugin.id === "s16le")!;
  const probe = plugin.probe(new Uint8Array(8226), {
    decodeAudio: false, showPackets: true, showFrames: true,
    limits: { maxInputBytes: 8226, maxMemoryBytes: 0, maxSamplesPerTrack: 2, maxCpuMs: 1000 }
  });
  assert.deepEqual(probe.packets!.map(packet => [packet.size, packet.pts]), [["8192", 0], ["34", 4096]]);
  assert.deepEqual(probe.frames!.map(frame => [frame.nb_samples, frame.pts]), [[4096, 0], [17, 4096]]);
  assert.deepEqual(probe.streams[0]!.tags, {});
});

for (const language of ["eng", "und"]) {
  it(`retains explicit ${language} language for PCM inside MOV`, () => {
    const plugin = plugins.find(plugin => plugin.id === "s16le")!;
    const doc = plugin.parse(new Uint8Array(16), { decodeAudio: false });
    const mov = serializeMp4({ ...doc, tracks: doc.tracks.map(track => ({ ...track, language })) }, { format: "mov" });
    assert.equal(probeMp4(mov).streams[0]!.tags!.language, language);
  });
}
