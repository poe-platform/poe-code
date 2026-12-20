import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { probeMp4Source } from './mp4-packets-source.js';

// FFprobe n7.0.2, recorded once; tests never invoke a reference executable.
const cases = JSON.parse(readFileSync(new URL('./fixtures/edit-list-probe.json', import.meta.url), 'utf8'));
for (const fixture of cases) it(`replays ${fixture.name} edits, advanced=${fixture.advanced}, ignore=${fixture.ignore}`, async () => {
  const bytes = readFileSync(new URL(`./fixtures/edit-list-${fixture.name}.${fixture.name === 'reversed' ? 'mp4' : 'm4a'}`, import.meta.url));
  const probe = await probeMp4Source({ size: bytes.length, async read(offset, length) {
    assert.ok(length <= 16384);
    return bytes.subarray(offset, offset + length);
  } }, { advancedEditList: fixture.advanced === '1', ignoreEditList: fixture.ignore === '1', showPackets: true, showFrames: true });
  const packets = [], frames = [], streams = [];
  for await (const row of probe.packets!) packets.push(Object.fromEntries(Object.entries(row).filter(([key, value]) => value !== undefined && ['pts', 'dts', 'duration', 'pos', 'flags', 'side_data_list'].includes(key))));
  for await (const row of probe.frames!) frames.push(Object.fromEntries(Object.entries(row).filter(([key, value]) => value !== undefined && ['pts', 'pkt_pos', 'nb_samples'].includes(key))));
  for await (const row of probe.streams) streams.push(Object.fromEntries(Object.entries(row).filter(([key]) => ['start_pts', 'duration_ts', 'nb_frames', 'nb_read_frames', 'nb_read_packets'].includes(key))));
  assert.deepEqual(packets, fixture.packets);
  assert.deepEqual(frames, fixture.frames);
  assert.deepEqual(streams, fixture.streams);
});

it('bounds repeated edit expansion and releases table pages on cancellation', async () => {
  const bytes = readFileSync(new URL('./fixtures/edit-list-repeated.m4a', import.meta.url));
  const source = { size: bytes.length, async read(offset: number, length: number) { return bytes.subarray(offset, offset + length); } };
  const { MediaBudgetTracker } = await import('./types.js');
  const { scanMp4Packets } = await import('./mp4-packets-source.js');
  for (const limits of [{ maxSamplesPerTrack: 35 }, { maxMemoryBytes: 1 }, { maxInputBytes: bytes.length - 1 }]) {
    await assert.rejects(async () => { for await (const packet of scanMp4Packets(source, { limits })) void packet; }, { limitName: Object.keys(limits)[0] });
  }
  const controller = new AbortController(), budget = new MediaBudgetTracker();
  const packets = scanMp4Packets(source, { signal: controller.signal, budget });
  assert.equal((await packets.next()).done, false);
  controller.abort(new Error('stop replay'));
  await assert.rejects(packets.next(), /stop replay/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
