import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { probeMkv } from "./containers/mkv.js";
import { MediaBudgetTracker } from "./types.js";

// FFprobe 5.1.4 recorded results agree with FFmpeg n7.0.2: unknown
// Matroska display units fall back to the H.264 SPS sample aspect ratio.
for (const [unit, sar, dar] of [
  [3, "4:3", "16:9"],
  [4, "1:1", "4:3"],
  [5, "1:1", "4:3"]
] as const) {
  it(`uses container or H.264 aspect ratio for Matroska display unit ${unit}`, () => {
    const bytes = readFileSync(new URL("./fixtures/display-unit-ratio.mkv", import.meta.url));
    const offset = bytes.indexOf(Buffer.from([0x54, 0xb2, 0x81, 3]));
    assert.ok(offset >= 0);
    bytes[offset + 3] = unit;
    const budget = new MediaBudgetTracker({
      maxInputBytes: bytes.length, maxMemoryBytes: 4194304, maxCpuMs: 1000
    });
    const stream = probeMkv(bytes, { budget }).streams[0]!;
    assert.equal(stream.width, 64);
    assert.equal(stream.height, 48);
    assert.equal(stream.sample_aspect_ratio, sar);
    assert.equal(stream.display_aspect_ratio, dar);
    assert.equal(budget.getStats().decodedFrames, 0);
  });
}

it("does not infer square pixels when Matroska and H.264 have no aspect ratio", () => {
  const bytes = readFileSync(new URL("./fixtures/display-unit-ratio.mkv", import.meta.url));
  const unit = bytes.indexOf(Buffer.from([0x54, 0xb2, 0x81, 3]));
  const sps = bytes.indexOf(Buffer.from([0x67, 0x64, 0x10, 0x0a, 0xac, 0xb8, 0x8f, 0x60]));
  assert.ok(unit >= 0 && sps >= 0);
  bytes[unit + 3] = 4;
  bytes[sps + 7] = 0x20; // Clear vui_parameters_present_flag; retain rbsp_stop_one_bit.
  const stream = probeMkv(bytes).streams[0]!;
  assert.equal(stream.sample_aspect_ratio, undefined);
  assert.equal(stream.display_aspect_ratio, undefined);
});
