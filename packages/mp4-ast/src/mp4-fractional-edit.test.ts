import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { probeMp4, probeMp4Source, scanMp4Packets } from './index.js';

// Recorded FFmpeg/FFprobe 7.0.2 RGB24 MOV, 7 frames at 7/2 fps.
// Movie clock: 7000 Hz; media clock: 14336 Hz; each sample spans 4096 ticks.
const fixture = readFileSync(new URL('./fixtures/raw-mov-fractional.mov', import.meta.url));
for (const gap of [0, 700]) for (const mediaStart of [0, 2048]) {
  const bytes = Uint8Array.from(fixture), view = new DataView(bytes.buffer);
  const duration = mediaStart ? 13000 : 14000;
  view.setUint32(1076, gap + duration); // mvhd duration
  view.setUint32(1188, gap + duration); // tkhd duration
  view.setUint32(1284, gap); // leading empty edit duration
  view.setUint32(1296, duration);
  view.setInt32(1300, mediaStart);
  const source = { size: bytes.length, async read(offset: number, length: number) {
    return bytes.subarray(offset, offset + Math.min(length, 17));
  } };
  const start = gap ? 1434 : 0;
  const expected = Array.from({ length: 7 }, (_, i) => ({
    pts: start + (i - (mediaStart ? 1 : 0)) * 4096,
    dts: start + (i - (mediaStart ? 1 : 0)) * 4096,
    pos: String(36 + i * 144),
    flags: mediaStart && i === 0 ? 'KD_' : 'K__'
  }));
  for (const route of ['packets', 'source', 'resident'] as const) {
    it(`aligns fractional MOV edits: gap=${gap}, mediaStart=${mediaStart}, ${route}`, async () => {
      const probe = route === 'resident' ? probeMp4(bytes, { showPackets: true, showFrames: true })
        : await probeMp4Source(source, { showPackets: true, showFrames: true });
      const packets = [];
      for await (const packet of route === 'packets' ? scanMp4Packets(source) : probe.packets!) {
        packets.push({ pts: packet.pts, dts: packet.dts, pos: packet.pos, flags: packet.flags });
      }
      assert.deepEqual(packets, expected);
      if (route === 'packets') return;
      for await (const stream of probe.streams) {
        assert.equal(stream.start_pts, start);
        assert.equal(stream.nb_frames, '7');
        assert.equal(stream.nb_read_packets, '7');
        assert.equal(stream.nb_read_frames, mediaStart ? '6' : '7');
      }
      const frames = [];
      for await (const frame of probe.frames!) frames.push({ pts: frame.pts, pos: frame.pkt_pos });
      assert.deepEqual(frames, expected.slice(mediaStart ? 1 : 0).map(({ pts, pos }) => ({ pts, pos })));
    });
  }
}
