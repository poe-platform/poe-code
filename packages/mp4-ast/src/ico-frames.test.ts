import assert from "node:assert/strict";
import { it } from "node:test";
import fixtures from "./fixtures/ico-frames.json" with { type: "json" };
import { icoAst } from "./containers/ico.js";
import { MediaBudgetTracker } from "./types.js";

// Recorded FFprobe 7.0.2: a PNG in ICO has image metadata but no frame clock.
for (const { inputHex, frame: expected } of fixtures) {
  it(`omits decoded-frame timing for a ${expected.width}x${expected.height} PNG in ICO`, () => {
    const bytes = Buffer.from(inputHex, "hex");
    for (const showPackets of [false, true]) {
      const probe = icoAst().probe(bytes, { showFrames: true, showPackets });
      assert.equal(probe.frames?.length, 1);
      const frame = probe.frames![0]!;
      const { stream_index, width, height, pix_fmt } = frame;
      assert.deepEqual({ stream_index, width, height, pix_fmt }, expected);
      for (const field of ["pts", "pts_time", "pkt_dts", "pkt_dts_time",
        "best_effort_timestamp", "best_effort_timestamp_time", "pkt_duration", "pkt_duration_time",
        "duration", "duration_time"]) {
        assert.equal(Object.hasOwn(frame, field), false, field);
      }
    }
    assert.equal(bytes.toString("hex"), inputHex);
  });
}

it("retains ICO frame admission and CPU bounds", () => {
  const bytes = Buffer.from(fixtures[0]!.inputHex, "hex");
  for (const limits of [{ maxPixelsPerFrame: 255 }, { maxMemoryBytes: 1023 }, { maxFrames: 0 }, { maxCpuMs: -1 }]) {
    assert.throws(() => icoAst().probe(bytes, { showFrames: true, budget: new MediaBudgetTracker(limits) }),
      error => error instanceof Error && error.message.includes(Object.keys(limits)[0]!));
  }
});
