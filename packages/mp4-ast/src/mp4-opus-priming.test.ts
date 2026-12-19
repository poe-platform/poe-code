import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { probeMp4, probeMp4Source, type MediaProbePacket, type MediaProbeFrame } from './index.js';

// Recorded FFprobe 5.1.4: elst and dOps agree on 312 priming samples.
// All 38 Opus packets decode to 960 samples before the first-frame trim.
for (const route of ['buffer', 'source']) {
  test(`Opus MP4 priming is applied once: ${route}`, async () => {
    const bytes = readFileSync(new URL('./fixtures/opus-remux.mp4', import.meta.url));
    const probe = route === 'buffer'
      ? probeMp4(bytes, { showPackets: true, showFrames: true, decodeAudio: false })
      : await probeMp4Source({ size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + length); } },
        { showPackets: true, showFrames: true });
    const packets: MediaProbePacket[] = [], frames: MediaProbeFrame[] = [];
    for await (const row of probe.packets!) packets.push(row);
    for await (const row of probe.frames!) frames.push(row);
    assert.equal(packets.length, 38);
    assert.equal(frames.length, 38);
    for (let i = 0; i < 38; i++) {
      const packet = packets[i]!, frame = frames[i]!;
      const packetPts = i * 960 - 312, framePts = i === 0 ? 0 : packetPts;
      assert.equal(packet.pts, packetPts);
      assert.equal(packet.dts, packetPts);
      assert.equal(packet.duration, i === 37 ? 792 : 960);
      assert.deepEqual(packet.side_data_list, i === 0 ? [{
        side_data_type: 'Skip Samples', skip_samples: 312, discard_padding: 0, skip_reason: 0, discard_reason: 0
      }] : undefined);
      assert.equal(frame.pts, framePts);
      assert.equal(frame.pkt_dts, framePts);
      assert.equal(frame.best_effort_timestamp, framePts);
      assert.equal(frame.pts_time, (framePts / 48000).toFixed(6));
      assert.equal(frame.pkt_dts_time, frame.pts_time);
      assert.equal(frame.best_effort_timestamp_time, frame.pts_time);
      assert.equal(frame.nb_samples, i === 0 ? 648 : 960);
    }
  });
}
