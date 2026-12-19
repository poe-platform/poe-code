import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { parseMp4 } from './mp4.js';
import { probeMkv, serializeMkv } from './containers/mkv.js';
import { MediaBudgetTracker } from './types.js';

// Recorded FFprobe 5.1.4 results: VP8 is progressive even when Matroska
// declares top/bottom fields; the AVC display-ratio fixture is progressive too.
for (const name of ['vp8-field-normal', 'vp8-field-top', 'vp8-field-bottom', 'display-unit-ratio']) {
  it(`reports progressive frame flags independently of container fields: ${name}`, () => {
    const bytes = readFileSync(new URL(`./fixtures/${name}.mkv`, import.meta.url));
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 4 * 1024 * 1024, maxCpuMs: 1000 });
    const probe = probeMkv(bytes, { showFrames: true, budget });
    assert.deepEqual(probe.frames!.map(frame => ({
      interlaced_frame: frame.interlaced_frame,
      top_field_first: frame.top_field_first, pts: frame.pts
    })), [0, 500].map(pts => ({ interlaced_frame: 0, top_field_first: 0, pts })));
    assert.equal(budget.getStats().decodedFrames, 0);
  });
}

for (const [name, top] of [['tff', 1], ['bff', 0]] as const) {
  it(`reads each AVC picture's ${name} flags instead of the Matroska declaration`, () => {
    const doc = parseMp4(readFileSync(new URL(`./fixtures/h264-${name}.mp4`, import.meta.url)));
    const track = doc.tracks[0]!;
    const bytes = serializeMkv({ ...doc, tracks: [{ ...track,
      codecDescriptions: track.codecDescriptions.map(desc => ({ ...desc, fieldOrder: 'progressive' }))
    }] });
    const probe = probeMkv(bytes, { showFrames: true });
    assert.equal(probe.streams[0]!.field_order, 'progressive');
    assert.equal(probe.frames!.length, 2);
    for (const frame of probe.frames!) {
      assert.equal(frame.interlaced_frame, 1);
      assert.equal(frame.top_field_first, top);
    }
  });
}

it('keeps per-picture flags when successive AVC pictures change field order', () => {
  const docs = ['tff', 'bff'].map(name => parseMp4(readFileSync(new URL(`./fixtures/h264-${name}.mp4`, import.meta.url))));
  const track = docs[0]!.tracks[0]!;
  const bytes = serializeMkv({ ...docs[0]!, tracks: [{ ...track, samples: [
    track.samples[0]!, { ...docs[1]!.tracks[0]!.samples[0]!, pts: track.samples[1]!.pts, dts: track.samples[1]!.dts }
  ] }] });
  const frames = probeMkv(bytes, { showFrames: true }).frames!;
  assert.deepEqual(frames.map(frame => [frame.pts, frame.interlaced_frame, frame.top_field_first]),
    [[0, 1, 1], [40, 1, 0]]);
});

it('does not label unsupported codec pictures progressive', () => {
  const bytes = readFileSync(new URL('./fixtures/ffv1-v3.mkv', import.meta.url));
  const frames = probeMkv(bytes, { showFrames: true }).frames!;
  assert.ok(frames.length > 0);
  for (const frame of frames) {
    assert.equal(frame.interlaced_frame, undefined);
    assert.equal(frame.top_field_first, undefined);
  }
});
