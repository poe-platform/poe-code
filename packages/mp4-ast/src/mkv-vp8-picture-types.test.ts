import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMkv, probeMkv } from "./containers/mkv.js";
import { buildProbeResultFromDoc } from "./mp4.js";

// Recorded FFprobe 5.1.4 (@ffmpeg/core 0.12.10) picture types.
for (const [name, types] of [["stereo-none", ["I", "P"]], ["projection-flat", ["I", "I"]]] as const) {
  it(`reads VP8 picture types from ${name} frame payloads`, () => {
    const bytes = readFileSync(new URL(`./fixtures/${name}.mkv`, import.meta.url));
    const probe = probeMkv(bytes, { showFrames: true, showPackets: true });
    assert.deepEqual(probe.frames?.map(frame => frame.pict_type), types);
    assert.deepEqual(probe.frames?.map(frame => frame.pts), [0, 500]);
    assert.deepEqual(probe.frames?.map(frame => frame.key_frame), types.map(type => Number(type === "I")));
    assert.equal(probeMkv(bytes).frames, undefined);
  });
}

it("uses the VP8 frame tag rather than Matroska sync flags", () => {
  const bytes = readFileSync(new URL("./fixtures/stereo-none.mkv", import.meta.url));
  const doc = parseMkv(bytes);
  const tracks = doc.tracks.map(track => ({ ...track,
    samples: track.samples.map(sample => ({ ...sample, isKeyframe: !sample.isKeyframe })) }));
  const probe = buildProbeResultFromDoc({ ...doc, tracks }, bytes.length, "input.mkv", { showFrames: true });
  assert.deepEqual(probe.frames?.map(frame => frame.pict_type), ["I", "P"]);
});
