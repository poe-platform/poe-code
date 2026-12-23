import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { decodeVideo } from "./index.js";
import fixture from "./vp8-fixture.json" with { type: "json" };

const packets = fixture.packets.map((data, index) => ({ data: Buffer.from(data, "base64"), pts: index * 500, dts: index * 500, duration: 500 }));
const expected = inflateSync(Buffer.from(fixture.yuv420p, "base64"));

it("decodes VP8 frames with exact native pixels and timestamps", () => {
  const frames = [...decodeVideo("VP8", packets, new Uint8Array(), 64 * 32)];
  assert.deepEqual(frames.map(frame => [frame.width, frame.height, frame.pts, frame.duration]), [[64, 32, 0, 500], [64, 32, 500, 500]]);
  assert.deepEqual(Buffer.concat(frames.map(frame => frame.native!.pixels)), expected);
});

it("stops VP8 packet demand and releases the decoder when the caller returns", () => {
  function* source() { yield packets[0]!; assert.fail("read beyond the requested frame"); }
  for (let i = 0; i < 3; i++) {
    const frames = decodeVideo("VP8", source(), new Uint8Array(), 64 * 32);
    assert.deepEqual(Buffer.from(frames.next().value!.native!.pixels), expected.subarray(0, 3072));
    frames.return(undefined);
  }
});

for (const failure of ["memory", "pixels", "cancel", "packet", "early return", "complete"]) {
  it(`releases VP8 decoder scratch on ${failure}`, () => {
    let current = 17;
    let retained = 0;
    let checks = 0;
    let allocations = 0;
    const reason = new Error(failure);
    const budget = {
      checkCpu() { if (++checks === 3 && failure === "cancel") throw reason; },
      recordFrame() {},
      allocateMemory(bytes: number) {
        current += bytes;
        if (++allocations === (failure === "pixels" ? 3 : 1) && ["memory", "pixels"].includes(failure)) throw reason;
      },
      releaseMemory(bytes: number) { current -= bytes; },
      getStats() { return { currentMemoryBytes: current }; }
    };
    const frames = decodeVideo("VP8", failure === "packet" ? [{ ...packets[0]!, data: Uint8Array.of(255) }] : packets, new Uint8Array(), 64 * 32, budget);
    if (["memory", "pixels", "cancel", "packet"].includes(failure)) {
      assert.throws(() => [...frames], failure === "packet" ? /VP8/ : error => error === reason);
    } else {
      for (const frame of frames) {
        retained += frame.data.length + frame.native!.pixels.length;
        if (failure === "early return") break;
      }
    }
    assert.equal(current, 17 + retained);
  });
}

it("rejects VP8 dimensions above the pixel limit", () => {
  assert.throws(() => [...decodeVideo("VP8", packets, new Uint8Array(), 256)], /VP8/);
});
