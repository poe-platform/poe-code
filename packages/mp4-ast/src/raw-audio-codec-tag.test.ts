import assert from "node:assert/strict";
import { it } from "node:test";
import { allMediaAsts } from "./containers/adapters.js";
import { rawAudioAsts } from "./containers/raw-audio.js";

// FFmpeg n7.0.2 pcmdec.c leaves codec_tag zero for headerless PCM.
for (const format of [...rawAudioAsts().map(ast => ast.id), "vidc"]) {
  it(`reports no container codec tag for raw ${format}`, () => {
    const ast = allMediaAsts().find(plugin => plugin.id === format)!;
    const probe = ast.probe(new Uint8Array(16), { decodeAudio: false, limits: { maxMemoryBytes: 0 } });
    const stream = probe.streams[0]!;
    assert.equal(stream.codec_name, `pcm_${format === "sln" ? "s16le" : format}`);
    assert.equal(stream.codec_tag_string, "[0][0][0][0]");
    assert.equal(stream.codec_tag, "0x0000");
  });
}

it("keeps raw PCM packet sizes and timestamps when reporting the zero codec tag", () => {
  const ast = rawAudioAsts().find(plugin => plugin.id === "s16le")!;
  const probe = ast.probe(new Uint8Array(8226), {
    decodeAudio: false, showPackets: true, showFrames: true,
    limits: { maxInputBytes: 8226, maxMemoryBytes: 0, maxSamplesPerTrack: 2, maxCpuMs: 1000 }
  });
  assert.deepEqual(probe.packets!.map(packet => [packet.size, packet.pts]), [["8192", 0], ["34", 4096]]);
  assert.deepEqual(probe.frames!.map(frame => [frame.nb_samples, frame.pts]), [[4096, 0], [17, 4096]]);
  assert.equal(probe.streams[0]!.codec_tag_string, "[0][0][0][0]");
  assert.equal(probe.streams[0]!.codec_tag, "0x0000");
});
