import assert from "node:assert/strict";
import { it } from "node:test";
import { decodeH264 } from "./index.js";
import { encodeH264Preset } from "./x264-encoder.js";

it("passes full-range BT.2020 signaling to x264 without changing lossless samples", () => {
  const frame = { y: Uint8Array.from({ length: 48 }, (_, i) => i * 5),
    u: new Uint8Array(12).fill(80), v: new Uint8Array(12).fill(170), pts: 0, keyframe: true };
  const packets = [...encodeH264Preset([frame], 8, 6, 4, 1, "medium", 0, 0, 0, false, 23, "yuv420p", -1, undefined,
    { range: 2, primaries: 9, transfer: 16, matrix: 9 })];
  const decoded = [...decodeH264(packets.map(packet => ({ ...packet, duration: 1 })), new Uint8Array(), 48)];
  assert.equal(decoded.length, 1);
  assert.equal(decoded[0]!.native!.fullRange, 1);
  assert.equal(decoded[0]!.native!.colorspace, 9);
  assert.deepEqual(Buffer.from(decoded[0]!.native!.pixels), Buffer.concat([frame.y, frame.u, frame.v]));
});
