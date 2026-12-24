import assert from "node:assert/strict";
import { it } from "node:test";
import { decodeVideo } from "./index.js";
import fixture from "./hevc-fixture.json" with { type: "json" };

const packets = fixture.packets.map(packet => ({ ...packet, data: Buffer.from(packet.data, "base64") }));
const extra = Buffer.from(fixture.extra, "base64");
const expected = Buffer.from(fixture.yuv, "base64");

it("decodes HEVC references and flushes reordered frames with native pixels and timestamps", () => {
  const frames = [...decodeVideo("HEVC", packets, extra, 64 * 64)];
  assert.deepEqual(frames.map(frame => [frame.width, frame.height, frame.pts, frame.duration]),
    [...packets].sort((a, b) => a.pts - b.pts).map(packet => [16, 16, packet.pts, packet.duration]));
  assert.deepEqual(Buffer.concat(frames.map(frame => frame.native!.pixels)), expected);
});

for (const failure of ["memory", "cancel", "packet", "early return", "complete"]) {
  it(`releases HEVC scratch and retains only caller-owned pixels on ${failure}`, () => {
    let current = 17;
    let retained = 0;
    let checks = 0;
    const reason = new Error(failure);
    const budget = {
      checkCpu() { if (++checks === 4 && failure === "cancel") throw reason; },
      recordFrame() {},
      allocateMemory(bytes: number) { current += bytes; if (failure === "memory") throw reason; },
      releaseMemory(bytes: number) { current -= bytes; },
      getStats() { return { currentMemoryBytes: current }; }
    };
    const frames = decodeVideo("HEVC", failure === "packet" ? [{ ...packets[0]!, data: Uint8Array.of(0, 0, 1, 0, 38, 1) }] : packets,
      extra, 64 * 64, budget);
    if (["memory", "cancel", "packet"].includes(failure)) {
      assert.throws(() => [...frames], failure === "packet" ? /HEVC/ : error => error === reason);
    } else {
      for (const frame of frames) {
        retained += frame.data.length + frame.native!.pixels.length;
        if (failure === "early return") break;
      }
    }
    assert.equal(current, 17 + retained);
  });
}

it("rejects HEVC coded dimensions above the admitted pixel limit", () => {
  assert.throws(() => [...decodeVideo("HEVC", packets, extra, 1)], /HEVC/);
});

it("does not request another HEVC packet after the consumer stops at its first picture", () => {
  function* source() {
    yield* packets;
    assert.fail("read beyond the requested picture");
  }
  const frames = decodeVideo("HEVC", source(), extra, 64 * 64);
  assert.deepEqual(Buffer.from(frames.next().value!.native!.pixels), expected.subarray(0, 384));
  frames.return(undefined);
});
