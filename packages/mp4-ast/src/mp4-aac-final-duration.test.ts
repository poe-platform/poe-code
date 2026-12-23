import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { parseMp4, probeMp4, probeMp4Source, type MediaProbePacket } from './index.js';

// Native FFprobe 7.0.2 recordings: 16 kHz MP4 with a 61 ms empty edit,
// its trimmed and synchronized controls, and 48 kHz MOV delayed by 478 ms.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL(
  './fixtures/mp4-aac-final-duration.json.gz', import.meta.url))).toString()) as {
  name: string; inputHex: string;
  packets: { stream_index: number; pts: number; duration: number; data_hash: string }[];
  streams: { index: number; time_base: string; start_pts: number; duration_ts: number }[];
}[];

for (const fixture of fixtures) for (const route of ['resident', 'source']) {
  it(`retains native AAC packet timing and payloads: ${fixture.name}, ${route}`, async () => {
    const bytes = Buffer.from(fixture.inputHex, 'hex');
    const options = { showPackets: true, showFrames: true, decodeAudio: false };
    const probe = route === 'resident' ? probeMp4(bytes, options) : await probeMp4Source({
      size: bytes.length,
      async read(offset, length) {
        assert.ok(length <= 16384);
        return bytes.subarray(offset, offset + Math.min(length, 17));
      }
    }, options);
    const packets: MediaProbePacket[] = [];
    for await (const packet of probe.packets!) if (packet.codec_type === 'audio') packets.push(packet);
    assert.deepEqual([...packets].sort((a, b) => a.stream_index - b.stream_index).map(packet => ({
      stream_index: packet.stream_index, pts: packet.pts, duration: packet.duration,
      data_hash: `SHA256:${createHash('sha256').update(bytes.subarray(
        Number(packet.pos), Number(packet.pos) + Number(packet.size))).digest('hex')}`
    })), [...fixture.packets].sort((a, b) => a.stream_index - b.stream_index));
    const streams = [];
    for await (const stream of probe.streams) {
      const rate = Number(stream.sample_rate);
      if (stream.codec_type !== 'audio') continue;
      streams.push({ index: stream.index, time_base: stream.time_base,
        start_pts: stream.start_pts, duration_ts: stream.duration_ts });
      for (const packet of packets.filter(packet => packet.stream_index === stream.index)) {
        assert.equal(packet.pts_time, (packet.pts! / rate).toFixed(6));
        assert.equal(packet.duration_time, (packet.duration! / rate).toFixed(6));
      }
    }
    assert.deepEqual(streams, fixture.streams);
    const tracks = parseMp4(bytes).tracks;
    for await (const frame of probe.frames!) {
      if (frame.media_type !== 'audio') continue;
      const last = tracks[frame.stream_index]!.samples.at(-1)!;
      if (Number(frame.pkt_pos) === last.offset) assert.equal(frame.duration, last.duration);
    }
  });
}
