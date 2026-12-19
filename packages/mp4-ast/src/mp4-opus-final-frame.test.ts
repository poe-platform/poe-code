import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { probeMp4, probeMp4Source, type MediaProbeFrame, type MediaProbePacket } from './index.js';

// Recorded FFprobe 5.1.4: the last MP4 packet has no decoder discard padding.
// Its 792 duration ticks do not shorten the 960 samples encoded by its Opus TOC.
for (const route of ['buffer', 'source']) {
  test(`preserves the complete final Opus frame independently of MP4 duration: ${route}`, async () => {
    const bytes = readFileSync(new URL('./fixtures/opus-remux.mp4', import.meta.url));
    const limits = { maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000 };
    const source = { size: bytes.length, async read(offset: number, length: number) {
      // The mdat payload spans [44, 7410). Frame inspection needs only the TOC.
      if (offset >= 44 && offset < 7410) assert.ok(length <= 2);
      return bytes.subarray(offset, offset + Math.min(length, 7));
    } };
    const result = route === 'buffer'
      ? probeMp4(bytes, { showPackets: true, showFrames: true, decodeAudio: false, limits })
      : await probeMp4Source(source, { showPackets: true, showFrames: true, limits });
    let packet: MediaProbePacket | undefined, frame: MediaProbeFrame | undefined;
    for await (const row of result.packets!) packet = row;
    for await (const row of result.frames!) frame = row;
    assert.equal(packet!.pos, '7093');
    assert.equal(packet!.size, '317');
    assert.equal(bytes[7093], 0xf8);
    assert.equal(packet!.duration, 792);
    assert.equal(packet!.side_data_list, undefined);
    assert.equal(frame!.nb_samples, 960);
  });
}
