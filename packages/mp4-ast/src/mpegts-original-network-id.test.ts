import assert from "node:assert/strict";
import { it } from "node:test";
import { createSyntheticMp4, MediaBudgetTracker, parseMp4, serializeMpegTs } from "./index.js";

const input = parseMp4(createSyntheticMp4({ frameCount: 1, includeAudio: true }));

for (const networkId of [undefined, 1, 513, 65535]) {
  it(`sets only the SDT original network ID to ${networkId ?? "default"}`, () => {
    const baseline = Buffer.from(serializeMpegTs(input, { mpegtsServiceId: 42 }));
    const budget = new MediaBudgetTracker();
    const bytes = serializeMpegTs(input, { mpegtsServiceId: 42, mpegtsOriginalNetworkId: networkId, budget });
    assert.equal(bytes.length, baseline.length);
    let tables = 0;
    for (let offset = 0; offset < bytes.length; offset += 188) {
      const packet = Buffer.from(bytes.subarray(offset, offset + 188));
      if ((packet.readUInt16BE(1) & 8191) !== 17) {
        assert.deepEqual(packet, baseline.subarray(offset, offset + 188));
        continue;
      }
      tables++;
      const start = 5 + packet[4]!;
      const section = packet.subarray(start, start + 3 + (packet.readUInt16BE(start + 1) & 4095));
      assert.equal(section.readUInt16BE(8), networkId ?? 65281);
      assert.equal(section.readUInt16BE(3), 1, "transport ID");
      assert.equal(section.readUInt16BE(11), 42, "service ID");
      let crc = 0xffffffff;
      for (const byte of section) {
        crc ^= byte << 24;
        for (let bit = 0; bit < 8; bit++) crc = (crc << 1) ^ (crc & 0x80000000 ? 0x04c11db7 : 0);
      }
      assert.equal(crc, 0);
    }
    assert.ok(tables > 0);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });
}

it("rejects invalid original network IDs before serialization", () => {
  for (const networkId of [0, -1, 65536, 1.5, NaN, Infinity]) {
    assert.throws(() => serializeMpegTs(input, { mpegtsOriginalNetworkId: networkId }), /mpegts_original_network_id/);
  }
});

it("keeps network ID output within existing memory, output and CPU budgets", () => {
  for (const limits of [{ maxOutputBytes: 188 }, { maxMemoryBytes: 188 }, { maxCpuMs: -1 }]) {
    assert.throws(() => serializeMpegTs(input, { mpegtsOriginalNetworkId: 513, limits }), { name: "MediaLimitExceededError" });
  }
});
