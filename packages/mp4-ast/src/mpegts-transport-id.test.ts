import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { MediaBudgetTracker, parseMp4, serializeMpegTs } from "./index.js";

const input = parseMp4(readFileSync(new URL("./fixtures/aac-copy.m4a", import.meta.url)));

for (const id of [undefined, 1, 514, 65535]) {
  it(`sets transport ID ${id ?? "default"} in every PAT and SDT only`, () => {
    const baseline = serializeMpegTs(input);
    const bytes = serializeMpegTs(input, { mpegtsTransportStreamId: id });
    assert.equal(bytes.length, baseline.length);
    const counts = new Map<number, number>();
    for (let offset = 0; offset < bytes.length; offset += 188) {
      const packet = Buffer.from(bytes.subarray(offset, offset + 188));
      const original = baseline.subarray(offset, offset + 188);
      const pid = packet.readUInt16BE(1) & 8191;
      if (pid !== 0 && pid !== 17) {
        assert.deepEqual(new Uint8Array(packet), original, "PMT and media remain unchanged");
        continue;
      }
      counts.set(pid, (counts.get(pid) ?? 0) + 1);
      const start = 5 + packet[4]!;
      const section = packet.subarray(start, start + 3 + (packet.readUInt16BE(start + 1) & 4095));
      assert.equal(section.readUInt16BE(3), id ?? 1);
      assert.equal(section.readUInt16BE(pid === 0 ? 8 : 11), 1, "service ID");
      if (pid === 17) assert.equal(section.readUInt16BE(8), 65281, "original network ID");
      let crc = 0xffffffff;
      for (const byte of section) {
        crc ^= byte << 24;
        for (let bit = 0; bit < 8; bit++) crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0);
      }
      assert.equal(crc >>> 0, 0, "valid section CRC");
      // Restore only the ID and CRC to prove no other byte changed.
      packet.set(original.subarray(start + 3, start + 5), start + 3);
      packet.set(original.subarray(start + section.length - 4, start + section.length), start + section.length - 4);
      assert.deepEqual(new Uint8Array(packet), original);
    }
    assert.ok(counts.get(0)! > 1, "repeated PATs");
    assert.ok(counts.has(17), "SDT");
  });
}

it("rejects invalid transport IDs before serialization", () => {
  for (const id of [0, -1, 65536, 1.5, NaN, Infinity]) {
    assert.throws(() => serializeMpegTs(input, { mpegtsTransportStreamId: id }), /mpegts_transport_stream_id/);
  }
});

it("keeps transport ID changes within the existing memory, output and CPU budgets", () => {
  const baseline = new MediaBudgetTracker();
  const changed = new MediaBudgetTracker();
  serializeMpegTs(input, { budget: baseline });
  serializeMpegTs(input, { mpegtsTransportStreamId: 514, budget: changed });
  assert.equal(changed.getStats().peakMemoryBytes, baseline.getStats().peakMemoryBytes);
  assert.equal(changed.getStats().currentMemoryBytes, 0);
  for (const limits of [{ maxOutputBytes: 188 }, { maxMemoryBytes: 188 }, { maxCpuMs: -1 }]) {
    assert.throws(() => serializeMpegTs(input, { mpegtsTransportStreamId: 514, limits }), { name: "MediaLimitExceededError" });
  }
});
