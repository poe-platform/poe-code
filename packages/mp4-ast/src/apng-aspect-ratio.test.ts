import assert from "node:assert/strict";
import { it } from "node:test";
import { apngAst } from "./containers/apng.js";
import { MediaBudgetTracker } from "./types.js";
import fixtures from "./fixtures/apng-aspect-ratio.json" with { type: "json" };

// Recorded FFprobe 7.0.2 ratios for metric and unitless PNG pixel densities.
for (const { name, inputHex, frames, sampleAspectRatio, displayAspectRatio } of fixtures) {
  it(`preserves shared APNG pixel density for ${name}`, () => {
    const bytes = Buffer.from(inputHex, "hex");
    const budget = new MediaBudgetTracker({ maxFrames: frames });
    const probe = apngAst().probe(bytes, { showFrames: true, budget });
    assert.equal(probe.streams[0]!.sample_aspect_ratio, sampleAspectRatio);
    assert.equal(probe.streams[0]!.display_aspect_ratio, displayAspectRatio);
    assert.deepEqual(probe.frames!.map(frame => frame.sample_aspect_ratio), Array(frames).fill(sampleAspectRatio));
    assert.equal(budget.getStats().decodedFrames, frames);
  });
}

it("leaves APNG aspect ratios absent without pHYs", () => {
  const bytes = Buffer.from(fixtures[0]!.inputHex, "hex");
  const plain = Buffer.concat([bytes.subarray(0, 33), bytes.subarray(54)]);
  const probe = apngAst().probe(plain, { showFrames: true });
  assert.equal(probe.streams[0]!.sample_aspect_ratio, undefined);
  assert.equal(probe.streams[0]!.display_aspect_ratio, undefined);
  assert.deepEqual(probe.frames!.map(frame => frame.sample_aspect_ratio), [undefined, undefined, undefined]);
});
