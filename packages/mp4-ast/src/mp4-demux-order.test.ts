import assert from 'node:assert/strict';
import { it } from 'node:test';
import { scanMp4Packets } from './mp4-packets-source.js';
import { MediaBudgetTracker } from './types.js';
import fixture from './fixtures/mp4-demux-order.json' with { type: 'json' };

for (const stop of ['complete', 'return', 'abort', 'cpu', 'index', 'memory']) {
  it(`releases all track cursors after ${stop}`, async () => {
    const bytes = Buffer.from(fixture.cases[0]!.hex, 'hex');
    const budget = new MediaBudgetTracker(stop === 'memory' ? { maxMemoryBytes: 3000 } : {});
    const controller = new AbortController();
    let failIndex = false;
    const packets = scanMp4Packets({ size: bytes.length, async read(offset, length) {
      assert.ok(length <= 16384);
      // Native fixture stores mdat before moov: descriptor scans never read payload.
      assert.ok(offset + length <= 48 || offset >= 1528);
      return bytes.subarray(offset, offset + length);
    } }, { budget, signal: controller.signal, syncSamples() {
      const keys = new Set<number>();
      return { add(n) { keys.add(n); }, has(n) {
        if (failIndex) throw new Error('index failed');
        return keys.has(n);
      } };
    } });
    if (stop === 'memory') {
      await assert.rejects(packets.next(), /maxMemoryBytes/);
    } else {
      assert.equal((await packets.next()).done, false);
      assert.ok(budget.getStats().currentMemoryBytes > 0);
      if (stop === 'complete') {
        let count = 1;
        for await (const packet of packets) { assert.ok(packet.pos); count++; }
        assert.equal(count, 4);
      } else if (stop === 'return') await packets.return();
      else {
        if (stop === 'abort') controller.abort(new Error('cancelled'));
        if (stop === 'cpu') budget.checkCpu = () => { throw new Error('CPU admission'); };
        if (stop === 'index') failIndex = true;
        await assert.rejects(packets.next(), /cancelled|CPU admission|index failed/);
      }
    }
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    assert.ok(budget.getStats().peakMemoryBytes < 16384);
  });
}

for (const entry of fixture.cases.filter(row => row.name.startsWith('delay-'))) {
  it(`matches native demux order at ${entry.name}`, async () => {
    const bytes = Buffer.from(entry.hex, 'hex');
    const packets = [];
    for await (const packet of scanMp4Packets({ size: bytes.length, async read(offset, length) {
      return bytes.subarray(offset, offset + length);
    } }, { syncSamples() {
      const keys = new Set<number>();
      return { add(n) { keys.add(n); }, has(n) { return keys.has(n); } };
    } })) packets.push({ stream_index: packet.stream_index, dts_time: packet.dts_time });
    assert.deepEqual(packets, entry.packets.map(({ stream_index, dts_time }) => ({ stream_index, dts_time })));
  });
}
