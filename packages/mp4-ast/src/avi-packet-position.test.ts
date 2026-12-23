import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { parseAvi, probeAvi } from "./containers/avi.js";

// Recorded FFprobe 7.0.2 packet positions for three BGR24 pictures per AVI.
for (const [fixture, size, positions] of [
  [0, 768, [5686, 6462, 7238]],
  [1, 1536, [5686, 7230, 8774]]
] as const) {
  it(`retains physical AVI payload positions for ${size}-byte packets`, () => {
    const fixtureBytes = gunzipSync(readFileSync(new URL(`./fixtures/bgr-clock-${fixture}.avi.gz`, import.meta.url)));
    // File offsets are relative to the input view, not its backing allocation.
    const bytes = Buffer.concat([Buffer.alloc(13), fixtureBytes]).subarray(13);
    const before = Buffer.from(bytes);
    let chunk = bytes.indexOf("movi") + 4;
    for (const position of positions) {
      assert.equal(bytes.toString("ascii", chunk, chunk + 4), "00dc");
      assert.equal(chunk + 8, position);
      const length = bytes.readUInt32LE(chunk + 4);
      assert.equal(length, size);
      chunk += 8 + length + (length & 1);
    }
    const samples = parseAvi(bytes).tracks[0]!.samples;
    assert.deepEqual(samples.map(sample => sample.offset), positions);
    for (const [index, sample] of samples.entries()) {
      assert.equal(sample.data.buffer, bytes.buffer);
      assert.equal(sample.data.byteOffset - bytes.byteOffset, positions[index]);
      assert.equal(sample.size, size);
    }
    const probe = probeAvi(bytes, { showPackets: true });
    assert.deepEqual(probe.packets!.map(packet => [packet.pos, packet.size]),
      positions.map(position => [String(position), String(size)]));
    assert.deepEqual(bytes, before);
  });
}

it("keeps AVI chunk padding and intervening JUNK out of packet sizes", () => {
  const source = gunzipSync(readFileSync(new URL("./fixtures/bgr-clock-0.avi.gz", import.meta.url)));
  // Extend the first payload by one byte, pad to even, then insert odd-size JUNK.
  const bytes = Buffer.concat([source.subarray(0, 6454), Buffer.from([7, 0]),
    Buffer.from("JUNK"), Buffer.from([5, 0, 0, 0, 1, 2, 3, 4, 5, 0]), source.subarray(6454)]);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.writeUInt32LE(source.readUInt32LE(5670) + 16, 5670);
  bytes.writeUInt32LE(769, 5682);
  const probe = probeAvi(bytes, { showPackets: true });
  assert.deepEqual(probe.packets!.map(packet => [packet.pos, packet.size]),
    [["5686", "769"], ["6478", "768"], ["7254", "768"]]);
});

it("retains payload positions through the I420 sample conversion path", () => {
  const bytes = readFileSync(new URL("./fixtures/i420.avi", import.meta.url));
  const first = bytes.indexOf("movi") + 12;
  const probe = probeAvi(bytes, { showPackets: true });
  assert.deepEqual(probe.packets!.map(packet => [packet.pos, packet.size]),
    [[String(first), "384"], [String(first + 392), "384"]]);
});
