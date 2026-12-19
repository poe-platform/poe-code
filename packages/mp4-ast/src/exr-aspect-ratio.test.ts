import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";
import cases from "./fixtures/exr-aspect-ratio.json" with { type: "json" };

// Recorded FFprobe WASM ratios, with FFmpeg n7.0.2 section names.
for (const { name, inputHex, expected } of cases) {
  it(`preserves OpenEXR stream and frame aspect ratios for ${name}`, () => {
    const probe = image2Ast().probe(Buffer.from(inputHex, "hex"), { showFrames: true });
    const { sample_aspect_ratio, display_aspect_ratio } = probe.streams[0]!;
    assert.deepEqual({ sample_aspect_ratio, display_aspect_ratio }, expected.streams[0]);
    assert.deepEqual(probe.frames!.map(({ sample_aspect_ratio }) => ({ sample_aspect_ratio })), expected.frames);
  });
}

for (const [value, sample, display] of [
  [0.75, "3:4", "3:2"], [1.2, "6:5", "12:5"], [4 / 3, "4:3", "8:3"],
  [0, undefined, undefined], [-1, undefined, undefined], [NaN, undefined, undefined],
  [Infinity, undefined, undefined], [255, undefined, undefined], [510, undefined, undefined],
  [0.1, undefined, undefined], [0.25, "1:4", "1:2"], [2, "2:1", "4:1"]
] as const) {
  it(`bounds the rational conversion of EXR pixelAspectRatio ${value}`, () => {
    const bytes = Buffer.from(cases[0]!.inputHex, "hex");
    bytes.writeFloatLE(value, bytes.indexOf("pixelAspectRatio\0float\0") + 27);
    const stream = image2Ast().probe(bytes).streams[0]!;
    assert.equal(stream.sample_aspect_ratio, sample);
    assert.equal(stream.display_aspect_ratio, display);
  });
}

it("retains EXR memory and CPU admission limits", () => {
  const bytes = Buffer.from(cases[0]!.inputHex, "hex");
  assert.throws(() => image2Ast().probe(bytes, { limits: { maxMemoryBytes: 1 } }), /maxMemoryBytes/);
  assert.throws(() => image2Ast().probe(bytes, { limits: { maxCpuMs: -1 } }), /maxCpuMs/);
});
