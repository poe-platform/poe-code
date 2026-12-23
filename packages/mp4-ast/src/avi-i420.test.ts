import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseAvi, probeAvi, serializeAvi } from "./containers/avi.js";
import { createSyntheticMp4, parseMp4 } from "./mp4.js";

// FFmpeg 7.0.2: -f lavfi -i color=red:size=16x16:rate=4:duration=0.5 -c rawvideo -f avi.
const input = readFileSync(new URL("./fixtures/i420.avi", import.meta.url));
const frame = Buffer.concat([Buffer.alloc(256, 81), Buffer.alloc(64, 90), Buffer.alloc(64, 240)]);

it("identifies I420 without decoding or rewriting planar video packets", () => {
  const options = { decodeFrames: false, limits: { maxFrames: 0, maxMemoryBytes: 0 } };
  const track = parseAvi(input, options).tracks[0]!;
  assert.equal(track.codecDescriptions[0]!.codecName, "rawvideo");
  assert.equal(track.codecDescriptions[0]!.formatFourCC, "I420");
  assert.equal(track.codecDescriptions[0]!.pixFmt, "yuv420p");
  assert.equal(track.codecDescriptions[0]!.avcC, undefined);
  assert.equal(track.decodedVideoFrames, undefined);
  assert.deepEqual(track.samples.map(sample => Buffer.from(sample.data)), [frame, frame]);
  assert.deepEqual(track.samples.map(sample => [sample.pts / track.timescale,
    sample.duration / track.timescale, sample.isKeyframe]), [[0, 0.25, true], [0.25, 0.25, true]]);
  const probe = probeAvi(input, options);
  assert.deepEqual(probe.streams.map(({ codec_name, codec_type }) => ({ codec_name, codec_type })),
    [{ codec_name: "rawvideo", codec_type: "video" }]);
});

it("retains I420 headers and planar packets when copying AVI", () => {
  const copied = serializeAvi(parseAvi(input));
  const track = parseAvi(copied).tracks[0]!;
  assert.equal(track.codecDescriptions[0]!.codecName, "rawvideo");
  assert.equal(track.codecDescriptions[0]!.pixFmt, "yuv420p");
  assert.deepEqual(track.samples.map(sample => Buffer.from(sample.data)), [frame, frame]);
});

for (const limits of [{ maxInputBytes: 1 }, { maxSamplesPerTrack: 1 }, { maxDurationSeconds: 0.25 }, { maxStreams: 0 }]) {
  it(`checks I420 ${Object.keys(limits)[0]} before returning metadata`, () => {
    assert.throws(() => probeAvi(input, { decodeFrames: false, limits }),
      { name: "MediaLimitExceededError", limitName: Object.keys(limits)[0] });
  });
}

it("preserves BGR24 and real H.264 codec projection", () => {
  const bgr = readFileSync(new URL("./fixtures/bgr24.avi", import.meta.url));
  const h264 = serializeAvi(parseMp4(createSyntheticMp4({ width: 16, height: 16, frameCount: 2, includeAudio: false })));
  for (const [bytes, name, format] of [[bgr, "rawvideo", "bgr24"], [h264, "h264", "yuv420p"]] as const) {
    const stream = probeAvi(bytes).streams[0]!;
    assert.deepEqual([stream.codec_name, stream.codec_type, stream.pix_fmt], [name, "video", format]);
  }
});
