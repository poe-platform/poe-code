import assert from "node:assert/strict";
import { it } from "node:test";
import { rawAudioAsts } from "./containers/raw-audio.js";
import { auAst } from "./containers/au.js";

it("reports the default mono layout on raw PCM frames without decoding audio", () => {
  const bytes = new Uint8Array(8226);
  const probe = rawAudioAsts().find(ast => ast.id === "s16le")!.probe(bytes, {
    decodeAudio: false, showPackets: true, showFrames: true,
    limits: { maxInputBytes: bytes.length, maxMemoryBytes: 0, maxSamplesPerTrack: 2, maxCpuMs: 1000 }
  });
  assert.equal(probe.streams[0]!.channel_layout, "mono");
  assert.deepEqual(probe.packets!.map(packet => [packet.size, packet.pts]), [["8192", 0], ["34", 4096]]);
  assert.deepEqual(probe.frames!.map(frame => [frame.channels, frame.channel_layout, frame.pts, frame.nb_samples]),
    [[1, "mono", 0, 4096], [1, "mono", 4096, 17]]);
});

it("keeps PCM frame layouts unknown when the container only declares a channel count", () => {
  const bytes = new Uint8Array(24 + 16);
  const view = new DataView(bytes.buffer);
  [0x2e736e64, 24, 16, 3, 8000, 1].forEach((value, index) => view.setUint32(index * 4, value));
  const probe = auAst().probe(bytes, { decodeAudio: false, showFrames: true });
  assert.equal(probe.streams[0]!.channel_layout, undefined);
  assert.ok(probe.frames!.length > 0);
  for (const frame of probe.frames!) {
    assert.equal(frame.channels, 1);
    assert.equal(frame.channel_layout, undefined);
  }
});
