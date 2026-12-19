import assert from "node:assert/strict";
import { it } from "node:test";
import fixtures from "./fixtures/ico-bmp-formats.json" with { type: "json" };
import { icoAst } from "./containers/ico.js";
import { MediaBudgetTracker } from "./types.js";

// Recorded FFprobe WASM 5.1.4 packet sizes and positions, in directory order.
const packets = [
  [{ stream_index: 0, size: "134", pos: "-1" }],
  [{ stream_index: 0, size: "134", pos: "-1" }, { stream_index: 1, size: "103", pos: "158" }],
  [{ stream_index: 0, size: "86", pos: "38" }, { stream_index: 1, size: "342", pos: "-1" }]
];

for (const [index, { name, inputHex }] of fixtures.entries()) {
  it(`reconstructs ${name} BMP packets without changing PNG data or the input`, () => {
    const bytes = Buffer.from(inputHex, "hex");
    const doc = icoAst().parse(bytes);
    const result = icoAst().probe(bytes, { showPackets: true });
    assert.deepEqual(result.packets?.map(({ stream_index, size, pos }) => ({
      stream_index, size, ...(pos === undefined ? {} : { pos })
    })), packets[index]);
    for (const [page, track] of doc.tracks.entries()) {
      const entry = 6 + page * 16;
      const offset = bytes.readUInt32LE(entry + 12);
      const payload = bytes.subarray(offset, offset + bytes.readUInt32LE(entry + 8));
      const sample = track.samples[0]!;
      const packet = Buffer.from(sample.data);
      assert.equal(sample.size, packet.length);
      if (track.codecDescriptions[0]!.codecName === "png") {
        assert.deepEqual(packet, payload);
        continue;
      }
      assert.equal(packet.toString("ascii", 0, 2), "BM");
      assert.equal(packet.readUInt32LE(2), packet.length);
      assert.equal(packet.readUInt32LE(6), 0);
      assert.equal(packet.readUInt32LE(10), 54);
      assert.equal(packet.readInt32LE(22), track.height);
      assert.deepEqual(packet.subarray(14, 22), payload.subarray(0, 8));
      assert.deepEqual(packet.subarray(26), payload.subarray(12));
      assert.equal(sample.offset, -1);
    }
    assert.equal(bytes.toString("hex"), inputHex);
  });
}

it("charges reconstructed BMP storage to the memory budget", () => {
  const bytes = Buffer.from(fixtures[0]!.inputHex, "hex");
  assert.throws(() => icoAst().parse(bytes, { budget: new MediaBudgetTracker({ maxMemoryBytes: 197 }) }),
    { name: "MediaLimitExceededError", limitName: "maxMemoryBytes" });
  assert.equal(icoAst().parse(bytes, { budget: new MediaBudgetTracker({ maxMemoryBytes: 198 }) }).tracks.length, 1);
});

it("places indexed BMP pixels after the palette and retains the AND mask", () => {
  const bytes = Buffer.alloc(78);
  bytes.writeUInt16LE(1, 2);
  bytes.writeUInt16LE(1, 4);
  bytes[6] = bytes[7] = 1;
  bytes.writeUInt16LE(1, 10);
  bytes.writeUInt16LE(1, 12);
  bytes.writeUInt32LE(56, 14);
  bytes.writeUInt32LE(22, 18);
  bytes.writeUInt32LE(40, 22);
  bytes.writeInt32LE(1, 26);
  bytes.writeInt32LE(2, 30);
  bytes.writeUInt16LE(1, 34);
  bytes.writeUInt16LE(1, 36);
  bytes.fill(255, 66, 69);
  bytes[70] = bytes[74] = 128;
  const packet = Buffer.from(icoAst().parse(bytes).tracks[0]!.samples[0]!.data);
  assert.equal(packet.readUInt32LE(10), 62);
  assert.equal(packet.readUInt32LE(46), 2);
  assert.deepEqual(packet.subarray(54), bytes.subarray(62));
  assert.equal(bytes.readUInt32LE(54), 0);
});
