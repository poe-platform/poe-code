import assert from "node:assert/strict";
import { it } from "node:test";
import { vocAst } from "./containers/voc.js";
import { MediaBudgetTracker } from "./types.js";

// FFprobe 5.1.4: repeat count 2, sixteen PCM bytes, zero-length repeat end.
const repeat = Buffer.from("437265617469766520566f6963652046696c651a1a0014011f11060200000200011200008300000102030405060708090a0b0c0d0e0f07000000", "hex");

for (const tail of ["00", "02080000202122232425262700"]) {
  it(`skips VOC repeats without replaying audio, tail=${tail}`, () => {
    const input = Buffer.concat([repeat, Buffer.from(tail, "hex")]);
    const track = vocAst().parse(input).tracks[0]!;
    assert.deepEqual(track.samples.map(({ offset, size, pts, duration }) => ({ offset, size, pts, duration })),
      [{ offset: 38, size: 16, pts: 0, duration: 16 }]);
    assert.deepEqual(track.samples[0]!.data, repeat.subarray(38, 54));
    assert.equal(track.decodedAudio!.channelData[0]!.length, 16);
    const frame = vocAst().probe(input, { showFrames: true }).frames![0]!;
    assert.equal(frame.pts, 0);
    assert.equal(frame.pkt_pos, "38");
    assert.equal(frame.pkt_size, "16");
    assert.equal(frame.nb_samples, 16);
    assert.equal(frame.duration, 16);
    assert.equal(frame.duration_time, "0.002000");
    assert.equal(frame.pkt_duration, undefined);
    assert.equal(frame.pkt_duration_time, undefined);
  });
}

it("skips a nonempty VOC repeat-end payload and continues at the next block", () => {
  const input = Buffer.concat([repeat.subarray(0, 54), Buffer.from("07010000ff02020000202100", "hex")]);
  const samples = vocAst().parse(input).tracks[0]!.samples;
  assert.deepEqual(samples.map(({ offset, size, pts, duration }) => ({ offset, size, pts, duration })), [
    { offset: 38, size: 16, pts: 0, duration: 16 },
    { offset: 63, size: 2, pts: 16, duration: 2 }
  ]);
});

it("bounds VOC repeat payloads and keeps input, memory and sample limits", () => {
  assert.throws(() => vocAst().parse(repeat.subarray(0, 31)), /Truncated VOC block/);
  for (const limits of [{ maxInputBytes: repeat.length - 1 }, { maxMemoryBytes: 15 }, { maxSamplesPerTrack: 0 }]) {
    assert.throws(() => vocAst().parse(repeat, { limits }), /Resource limit exceeded/);
  }
});

it("checks the caller budget while skipping successive VOC repeat markers", () => {
  const input = Buffer.concat([repeat.subarray(0, 26), repeat.subarray(26, 32), repeat.subarray(26)]);
  const controller = new AbortController(), reason = new Error("cancelled VOC iteration");
  let checks = 0;
  const budget = new class extends MediaBudgetTracker {
    override checkCpu() {
      if (++checks === 2) controller.abort(reason);
      controller.signal.throwIfAborted();
      super.checkCpu();
    }
  }();
  assert.throws(() => vocAst().parse(input, { budget }), error => error === reason);
  assert.equal(checks, 2);
});
