import assert from "node:assert/strict";
import { it } from "node:test";
import { decodeVideo } from "./index.js";
import fixture from "./av1-fixture.json" with { type: "json" };

// Recorded native FFmpeg 7.0.2, three 16x16 yuv420p pictures at 3 fps.
const packets = fixture.packets.map(packet => ({ ...packet, duration: Math.round(packet.duration), data: Buffer.from(packet.data, "base64") }));
const expected = Buffer.from(fixture.yuv420p, "base64");

it("decodes AV1 reference pictures with exact native pixels and timestamps", () => {
  const frames = [...decodeVideo("AV1", packets, new Uint8Array(), 64 * 64)];
  assert.deepEqual(frames.map(frame => [frame.width, frame.height, frame.pts, frame.duration]), [[16, 16, 0, 333], [16, 16, 333, 333], [16, 16, 667, 333]]);
  assert.deepEqual(Buffer.concat(frames.map(frame => frame.native!.pixels)), expected);
});

it("does not request another AV1 packet after early iterator disposal", () => {
  function* source() { yield packets[0]!; assert.fail("read beyond the requested picture"); }
  for (let i = 0; i < 3; i++) {
    const frames = decodeVideo("AV1", source(), new Uint8Array(), 64 * 64);
    assert.deepEqual(Buffer.from(frames.next().value!.native!.pixels), expected.subarray(0, 384));
    frames.return(undefined);
  }
});

for (const failure of ["memory", "cancel", "packet", "early return", "complete"]) {
  it(`releases AV1 scratch and retains only caller-owned pixels on ${failure}`, () => {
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
    const frames = decodeVideo("AV1", failure === "packet" ? [{ ...packets[0]!, data: Uint8Array.of(255) }] : packets,
      new Uint8Array(), 64 * 64, budget);
    if (["memory", "cancel", "packet"].includes(failure)) {
      assert.throws(() => [...frames], failure === "packet" ? /AV1/ : error => error === reason);
    } else {
      for (const frame of frames) {
        retained += frame.data.length + frame.native!.pixels.length;
        if (failure === "early return") break;
      }
    }
    assert.equal(current, 17 + retained);
  });
}

it("rejects AV1 coded dimensions above the admitted pixel limit", () => {
  assert.throws(() => [...decodeVideo("AV1", packets, new Uint8Array(), 1)], /AV1/);
});
