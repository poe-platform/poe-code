import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeH264Preset } from "./x264-encoder.js";

const frames = Array.from({ length: 8 }, (_, pts) => ({
  y: new Uint8Array(1024).fill(16 + pts * 12), u: new Uint8Array(256).fill(128), v: new Uint8Array(256).fill(128), pts, keyframe: false
}));

it("forwards reference counts to x264 and keeps its bounded reference range", () => {
  for (const [refs, expected] of [[-1, 3], [0, 1], [1, 1], [5, 5], [2147483647, 16]]) {
    const packets = [...encodeH264Preset(frames, 32, 32, 4, 1, "medium", 0, -1, 0, false, 23, "yuv420p", refs)];
    assert.equal(packets.length, frames.length);
    // x264's SEI reports the actual encoder configuration after parameter validation.
    assert.ok(new TextDecoder().decode(packets[0]!.data).includes(` ref=${expected} `), `refs=${refs}`);
  }
});

it("rejects invalid reference counts before allocating an encoder", () => {
  for (const refs of [-2, 1.5, NaN, Infinity, 2147483648]) {
    assert.throws(() => [...encodeH264Preset(frames, 32, 32, 4, 1, "medium", 0, -1, 0, false, 23, "yuv420p", refs)], /reference/);
  }
});
