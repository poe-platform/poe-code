import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeH264Preset } from "./x264-encoder.js";

const frames = [{ y: new Uint8Array(1024).fill(64), u: new Uint8Array(256).fill(128), v: new Uint8Array(256).fill(128), pts: 0, keyframe: true }];

it("encodes Annex A levels in the SPS", () => {
  for (const [level, idc] of [["1b", 9], ["1.0", 10], ["3.0", 30], ["30", 30], ["4.1", 41], ["6.2", 62]] as const) {
    const packets = [...encodeH264Preset(frames, 32, 32, 4, 1, "medium", undefined, undefined, undefined, undefined, undefined, undefined, undefined, level)];
    const bytes = packets[0]!.data;
    const sps = bytes.findIndex((byte, i) => byte === 0x67 && bytes[i - 1] === 1 && bytes[i - 2] === 0 && bytes[i - 3] === 0);
    assert.ok(sps >= 0);
    assert.equal(bytes[sps + 3], idc);
  }
});

it("rejects unknown levels before encoding", () => {
  for (const level of ["unknown", "3.7", "3.01", "0", "7.0", "", "NaN"]) {
    assert.throws(() => [...encodeH264Preset(frames, 32, 32, 4, 1, "medium", undefined, undefined, undefined, undefined, undefined, undefined, undefined, level)], /level/);
  }
});
