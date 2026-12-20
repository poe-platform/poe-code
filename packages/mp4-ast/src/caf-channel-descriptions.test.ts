import assert from "node:assert/strict";
import { it } from "node:test";
import { cafAst } from "./containers/caf.js";
import { MediaBudgetTracker } from "./types.js";

function caf(labels: readonly number[]) {
  const header = Buffer.from("636166660001000064657363000000000000002040bf4000000000006c70636d0000000000000002000000010000000100000010", "hex");
  header.writeUInt32BE(labels.length * 2, 36);
  header.writeUInt32BE(labels.length, 44);
  const chan = Buffer.alloc(24 + labels.length * 20);
  chan.write("chan");
  chan.writeBigInt64BE(BigInt(chan.length - 12), 4);
  chan.writeUInt32BE(labels.length, 20);
  labels.forEach((label, index) => chan.writeUInt32BE(label, 24 + index * 20));
  const data = Buffer.alloc(16 + labels.length * 2);
  data.write("data");
  data.writeBigInt64BE(BigInt(data.length - 12), 4);
  labels.forEach((_, index) => data.writeInt16BE(100 * (index + 1), 16 + index * 2));
  return Buffer.concat([header, chan, data]);
}

// Core Audio labels 1..18 map to FFmpeg channel IDs 0..17. Only native
// speaker order can become a mask without changing the meaning of PCM.
for (const [labels, layout, mask] of [
  [[1, 2, 3, 4, 10, 11], "5.1(side)", 1551],
  [[2, 1], "2 channels (FR+FL)", undefined],
  [[1, 1], "2 channels (FL+FL)", undefined],
  [[7, 8, 9, 12, 13, 14, 15, 16, 17, 18], "10 channels (FLC+FRC+BC+TC+TFL+TFC+TFR+TBL+TBC+TBR)", 260544]
] as const) {
  it(`preserves CAF description order ${labels.join(",")}`, () => {
    const bytes = caf(labels);
    const ast = cafAst();
    const track = ast.parse(bytes).tracks[0]!;
    assert.equal(track.codecDescriptions[0]!.channelLayout, layout);
    assert.equal(track.decodedAudio!.channelMask, mask);
    assert.deepEqual(track.decodedAudio!.channelData.map(samples => samples[0]),
      labels.map((_, index) => 100 * (index + 1) / 32768));
    assert.equal(ast.probe(bytes).streams[0]!.channel_layout, layout);
  });
}

it("ignores descriptions that extend beyond the chan chunk", () => {
  const bytes = caf([1, 2]);
  bytes.writeUInt32BE(0xffffffff, 72);
  assert.equal(cafAst().probe(bytes).streams[0]!.channel_layout, undefined);
});

it("does not turn unsupported labels or mismatched counts into a speaker mask", () => {
  for (const labels of [[0, 2], [19, 2], [0xffffffff, 2]]) {
    assert.equal(cafAst().parse(caf(labels)).tracks[0]!.decodedAudio!.channelMask, undefined);
  }
  const bytes = caf([1, 2]);
  bytes.writeUInt32BE(1, 72);
  assert.equal(cafAst().parse(bytes).tracks[0]!.decodedAudio!.channelMask, undefined);
});

it("checks the existing CPU budget while reading channel descriptions", () => {
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 4) throw new Error("description budget"); };
  const bytes = caf([1, 2, 3, 4, 10, 11]);
  bytes.writeBigInt64BE(-2n, 200); // Fail here if parsing reaches data before checking the description budget.
  assert.throws(() => cafAst().parse(bytes, { budget, decodeAudio: false }), /description budget/);
});
