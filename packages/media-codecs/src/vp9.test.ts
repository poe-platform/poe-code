import assert from "node:assert/strict";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { decodeVideo } from "./index.js";
import fixture from "./vp9-fixture.json" with { type: "json" };

// Native FFmpeg 7.0.2, 64x48 yuv420p, one keyframe and one interframe.
const packets = fixture.packets.map((data, i) => ({ data: Buffer.from(data, "base64"), pts: i * 100, dts: i * 100, duration: 100 }));
const expected = gunzipSync(Buffer.from(fixture.yuv420p, "base64"));

it("decodes VP9 reference pictures with exact native pixels and timestamps", () => {
  const frames = [...decodeVideo("VP9", packets, new Uint8Array(), 64 * 64)];
  assert.deepEqual(frames.map(frame => [frame.width, frame.height, frame.pts, frame.duration]), [[64, 48, 0, 100], [64, 48, 100, 100]]);
  assert.deepEqual(Buffer.concat(frames.map(frame => frame.native!.pixels)), expected);
});

it("does not request another VP9 packet after early iterator disposal", () => {
  function* source() { yield packets[0]!; assert.fail("read beyond the requested picture"); }
  for (let i = 0; i < 3; i++) {
    const frames = decodeVideo("VP9", source(), new Uint8Array(), 64 * 64);
    assert.deepEqual(Buffer.from(frames.next().value!.native!.pixels), expected.subarray(0, 4608));
    frames.return(undefined);
  }
});

for (const failure of ["memory", "cancel", "packet", "early return", "complete"]) {
  it(`releases VP9 scratch and retains only caller-owned pixels on ${failure}`, () => {
    let current = 17;
    let retained = 0;
    let checks = 0;
    const reason = new Error(failure);
    const budget = {
      checkCpu() { if (++checks === 3 && failure === "cancel") throw reason; },
      recordFrame() {},
      allocateMemory(bytes: number) { current += bytes; if (failure === "memory") throw reason; },
      releaseMemory(bytes: number) { current -= bytes; },
      getStats() { return { currentMemoryBytes: current }; }
    };
    const frames = decodeVideo("VP9", failure === "packet" ? [{ ...packets[0]!, data: Uint8Array.of(255) }] : packets,
      new Uint8Array(), 64 * 64, budget);
    if (["memory", "cancel", "packet"].includes(failure)) {
      assert.throws(() => [...frames], failure === "packet" ? /VP9/ : error => error === reason);
    } else {
      for (const frame of frames) {
        retained += frame.data.length + frame.native!.pixels.length;
        if (failure === "early return") break;
      }
    }
    assert.equal(current, 17 + retained);
  });
}

it("rejects VP9 coded dimensions above the admitted pixel limit", () => {
  assert.throws(() => [...decodeVideo("VP9", packets, new Uint8Array(), 256)], /VP9/);
});
