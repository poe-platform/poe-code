import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { MediaBudgetTracker, probeMp4, probeMp4Source } from './index.js';

// Native FFmpeg 7.0.2 RGB24 MOV, 8x6 at 4 fps, with two 250 ms elst segments.
// Recorded FFprobe positions identify source samples independently of timestamps.
const fixture = readFileSync(new URL('./fixtures/raw-mov-successive.mov', import.meta.url));
for (const [name, selections] of [
  ['split', [0, 2]], ['repeat', [1, 1]], ['reverse', [2, 0]]
] as const) {
  for (const route of ['source', 'resident'] as const) it(`replays ${name} MOV segments through ${route} probing`, async () => {
    const bytes = Uint8Array.from(fixture);
    const view = new DataView(bytes.buffer);
    selections.forEach((frame, i) => view.setInt32(692 + 20 + i * 12, frame * 4096));
    const options = { showPackets: true, showFrames: true };
    const probe = route === 'resident' ? probeMp4(bytes, options) : await probeMp4Source({
      size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + Math.min(length, 17)); }
    }, options);
    const packets = [], frames = [];
    for await (const packet of probe.packets!) packets.push(packet);
    for await (const frame of probe.frames!) frames.push(frame);
    assert.deepEqual(packets.map(({ pts, dts, duration, pos }) => ({ pts, dts, duration, pos })), selections.map((source, i) => ({
      pts: i * 4096, dts: i * 4096, duration: 4096, pos: String(36 + source * 144)
    })));
    assert.deepEqual(frames.map(({ pts, pkt_pos }) => [pts, pkt_pos]), selections.map((source, i) => [i * 4096, String(36 + source * 144)]));
    for await (const stream of probe.streams) {
      assert.equal(stream.nb_frames, '3');
      assert.equal(stream.nb_read_packets, '2');
      assert.equal(stream.nb_read_frames, '2');
      assert.equal(stream.start_pts, 0);
      assert.equal(stream.duration_ts, 8192);
    }
  });
}

it('bounds resident MOV edit replay with the caller sample limit', () => {
  // Two segments repeat all three samples: expansion exceeds the physical count.
  const bytes = Uint8Array.from(fixture), view = new DataView(bytes.buffer);
  for (let i = 0; i < 2; i++) {
    view.setUint32(692 + 16 + i * 12, 750);
    view.setInt32(692 + 20 + i * 12, 0);
  }
  for (const options of [{ budget: new MediaBudgetTracker({ maxSamplesPerTrack: 3 }) }, { limits: { maxSamplesPerTrack: 3 } }]) {
    assert.throws(() => probeMp4(bytes, { showPackets: true, ...options }), { limitName: 'maxSamplesPerTrack' });
  }
});

it('keeps all-key H.264 packet identity when edit ranges run backwards', async () => {
  const bytes = readFileSync(new URL('./fixtures/edit-list-reversed.mp4', import.meta.url));
  // Recorded FFprobe 7.0.2 selects physical samples [4, 5, 0, 1].
  const expected = [[0, 0, '2159'], [4096, 4096, '2555'], [8192, 8192, '48'], [12288, 12288, '971']];
  const resident = probeMp4(bytes, { showPackets: true });
  const source = await probeMp4Source({ size: bytes.length, async read(offset, length) {
    return bytes.subarray(offset, offset + length);
  } }, { showPackets: true });
  for (const probe of [resident, source]) {
    const packets = [];
    for await (const packet of probe.packets!) packets.push([packet.pts, packet.dts, packet.pos]);
    assert.deepEqual(packets, expected);
    for await (const stream of probe.streams) {
      assert.equal(stream.nb_frames, '12');
      assert.equal(stream.nb_read_packets, '4');
    }
  }
});
