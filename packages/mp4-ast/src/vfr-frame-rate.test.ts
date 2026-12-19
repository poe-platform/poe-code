import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { parseMp4, probeMp4, probeMp4Source, serializeMp4 } from './index.js';
import { matrixForRotation } from './binary.js';

// Lossless H.264 4:4:4, 4x2, SAR 2:1. Recorded FFmpeg 5.1.4 results:
// DTS/PTS 0,100,400 at 1/1000; durations 100,300,100; 6 fps, 20/3 tbr.
const fixture = readFileSync(new URL('./fixtures/vfr-h264.mp4', import.meta.url));
for (const reader of ['resident', 'source']) {
  it(`${reader} keeps VFR cadence separate from average rate and packet timing`, async () => {
    for (const rotation of [0, 90, 180, 270]) {
      const doc = parseMp4(fixture);
      const bytes = rotation ? serializeMp4({ ...doc, tracks: doc.tracks.map(track => ({
        ...track, matrix: matrixForRotation(rotation), rotation
      })) }) : fixture;
      const options = { showPackets: true, showFrames: true };
      const probe = reader === 'resident' ? probeMp4(bytes, options) : await probeMp4Source({
        size: bytes.length, async read(offset, length) { return bytes.slice(offset, offset + length); }
      }, { ...options, syncSamples: () => {
        const keys = new Set<number>();
        return { add(value) { keys.add(value); }, has(value) { return keys.has(value); } };
      } });
      for await (const stream of probe.streams) {
        assert.equal(stream.avg_frame_rate, '6/1');
        assert.equal(stream.r_frame_rate, '20/3');
        assert.equal(stream.width, 4);
        assert.equal(stream.height, 2);
        assert.equal(stream.sample_aspect_ratio, '2:1');
        assert.equal(stream.display_aspect_ratio, '4:1');
        if (rotation) assert.equal(stream.side_data_list?.[0]?.rotation, rotation === 270 ? 90 : -rotation);
      }
      const packets = [];
      for await (const packet of probe.packets!) packets.push([packet.pts, packet.dts, packet.duration]);
      assert.deepEqual(packets, [[0, 0, 100], [100, 100, 300], [400, 400, 100]]);
      const frames = [];
      for await (const frame of probe.frames!) frames.push([frame.pts, frame.duration]);
      assert.deepEqual(frames, [[0, 100], [100, 300], [400, 100]]);
    }
  });
}

for (const [durations, timescale, rate, average] of [
  [[100, 100, 100], 1000, '10/1', '10/1'],
  [[100, 100, 50], 1000, '10/1', '12/1'],
  [[1001, 1001, 1001], 30000, '30000/1001', '30000/1001'],
  [Array.from({ length: 20 }, (_, i) => i % 2 ? 300 : 100), 1000, '10/1', '5/1'],
  [[100], 1000, '10/1', '10/1'],
  [[], 1000, '0/0', '0/0']
] as const) {
  it(`preserves constant, terminal, NTSC, long VFR and empty timing: ${durations.length} frames, ${rate}`, async () => {
    const doc = parseMp4(fixture), track = doc.tracks[0]!;
    let dts = 0;
    const samples = durations.map(duration => {
      const sample = { ...track.samples[0]!, dts, pts: dts, duration };
      dts += duration;
      return sample;
    });
    const bytes = serializeMp4({ ...doc, tracks: [{ ...track, timescale, samples, duration: dts, editList: undefined }] });
    const resident = probeMp4(bytes);
    const source = await probeMp4Source({
      size: bytes.length, async read(offset, length) { return bytes.slice(offset, offset + length); }
    }, { syncSamples: () => {
      const keys = new Set<number>();
      return { add(value) { keys.add(value); }, has(value) { return keys.has(value); } };
    } });
    for (const probe of [resident, source]) for await (const stream of probe.streams) {
      assert.equal(stream.r_frame_rate, rate);
      assert.equal(stream.avg_frame_rate, average);
    }
  });
}
