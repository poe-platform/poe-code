import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import references from "./xfade-reference.json" with { type: "json" };
import { createXfadeTransition } from "./xfade.js";

const frames = [0, 1].map(input => ({
  width: 6, height: 4, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
  data: Uint8Array.from({ length: 96 }, (_, i) => i % 4 === 3 ? 255 : input === 0
    ? (Math.floor(i / 4) * 17 + i % 4 * 29 + 13) % 256
    : (Math.floor(i / 4) * 11 + i % 4 * 47 + 91) % 256)
} satisfies MediaVideoFrame));

// Recorded from FFmpeg n7.0.2 vf_xfade.c's 8-bit RGB transition routines,
// single slice, 6x4 spatial/color ramps, P=.875,.75,.5,.25. No native tool in tests.
for (const [transition, outputs] of Object.entries(references)) {
  it(`matches recorded ${transition} pixels throughout the transition`, async () => {
    const render = createXfadeTransition(transition);
    for (const [index, output] of outputs.entries()) {
      const actual = await render(frames[0]!, frames[1]!, [0.875, 0.75, 0.5, 0.25][index]!, new MediaBudgetTracker());
      const expected = Buffer.from(output, "base64");
      assert.equal(actual.length, expected.length);
      for (let i = 0; i < actual.length; i++) {
        assert.ok(Math.abs(actual[i]! - expected[i]!) <= 1,
          `${transition} P=${[0.875, 0.75, 0.5, 0.25][index]!}, byte ${i}: ${actual[i]} != ${expected[i]}`);
      }
    }
  });
}

it("keeps xfade work within memory, frame, CPU and cancellation budgets", async () => {
  const render = createXfadeTransition("hblur");
  for (const limits of [{ maxMemoryBytes: 1 }, { maxFrames: 0 }, { maxCpuMs: -1 }]) {
    await assert.rejects(render(frames[0]!, frames[1]!, 0.5, new MediaBudgetTracker(limits)));
  }
  await assert.rejects(render(frames[0]!, frames[1]!, 0.5, new MediaBudgetTracker(), AbortSignal.abort()));
});
