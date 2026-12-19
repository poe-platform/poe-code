import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMkv, probeMkv } from "./containers/mkv.js";
import { MediaBudgetTracker } from "./types.js";
import { vp9KeyframeInfo } from "./vp9.js";

// Recorded FFprobe 5.1.4 frame projections; headers independently checked against
// VP9 color_config(): profile 2, 10-bit 4:2:0; profile 3, 12-bit 4:4:4.
for (const [name, pixFmt, width, height, count, duration] of [
  ["dash-vp9-profile2-10", "yuv420p10le", 32, 24, 1, 200],
  ["dash-vp9-profile3-12", "yuv444p12le", 32, 24, 1, 200],
  ["dash-vp9", "yuv420p", 64, 48, 16, 125]
] as const) {
  it(`projects VP9 frame pixel formats without decoding ${name}`, () => {
    const bytes = readFileSync(new URL(`./fixtures/${name}.webm`, import.meta.url));
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 4194304, maxCpuMs: 1000 });
    const probe = probeMkv(bytes, { showFrames: true, showPackets: true, budget });
    assert.deepEqual(probe.frames?.map(frame => ({
      pix_fmt: frame.pix_fmt, width: frame.width, height: frame.height,
      pts: frame.pts, pkt_duration: frame.pkt_duration
    })), Array.from({ length: count }, (_, index) => ({
      pix_fmt: pixFmt, width, height, pts: index * duration, pkt_duration: duration
    })));
    assert.equal(probe.packets?.length, count);
    assert.deepEqual(probe.packets, probeMkv(bytes, { showPackets: true }).packets);
    assert.equal(budget.getStats().decodedFrames, 0);
  });
}

it("does not infer VP9 color from truncated or invalid keyframe headers", () => {
  const bytes = readFileSync(new URL("./fixtures/dash-vp9-profile3-12.webm", import.meta.url));
  const data = parseMkv(bytes).tracks[0]!.samples[0]!.data;
  for (let length = 0; length < 6; length++) {
    assert.equal(vp9KeyframeInfo(data.subarray(0, length)), undefined);
  }
  const invalid = data.slice();
  invalid[0] = invalid[0]! | 8; // Profile 3 reserved_zero bit.
  assert.equal(vp9KeyframeInfo(invalid), undefined);
  invalid[0] = data[0]!;
  invalid[2] = 0; // Invalid frame sync code.
  assert.equal(vp9KeyframeInfo(invalid), undefined);
});
