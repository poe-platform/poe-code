import assert from "node:assert/strict";
import { it } from "node:test";
import fixtures from "./fixtures/apng-keyframes.json" with { type: "json" };
import { apngAst } from "./containers/apng.js";

// Recorded FFprobe WASM 5.1.4 flags; FFmpeg 7 adds the clear corruption flag.
for (const { name, inputHex, flags } of fixtures) {
  it(`reports APNG packet key flags for ${name} without changing compositing`, () => {
    const input = Buffer.from(inputHex, "hex");
    const doc = apngAst().parse(input);
    assert.deepEqual(doc.tracks[0]!.samples.map(sample => sample.isKeyframe), flags.map(flag => flag === "K__"));
    const frames = doc.tracks[0]!.decodedVideoFrames!;
    assert.deepEqual(frames.map(frame => [frame.width, frame.height, frame.ptsSeconds, frame.durationSeconds]),
      [[4, 4, 0, .1], [4, 4, .1, .1]]);
    assert.deepEqual(Array.from(frames[0]!.data), Array.from({ length: 16 }, () => [45, 120, 77, 255]).flat());
    const partial = name.startsWith("partial") || name.startsWith("patchover");
    const over = ["patchover", "background", "over", "previous"].some(prefix => name.startsWith(prefix));
    assert.deepEqual(Array.from(frames[1]!.data), Array.from({ length: 16 }, (_, pixel) =>
      partial && ![5, 6, 9, 10].includes(pixel) ? [45, 120, 77, 255] : [45, 120, 77, over ? 255 : 128]).flat());
    assert.equal(input.toString("hex"), inputHex);
  });
}
