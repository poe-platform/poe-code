import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Inspect stored integers independently of the media parser, which can repair timing.
function box(bytes: Buffer, ...path: string[]): Buffer {
  const [name, ...children] = path;
  for (let offset = 0; offset < bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    assert.ok(size >= 8 && offset + size <= bytes.length);
    if (bytes.toString("ascii", offset + 4, offset + 8) === name) {
      const payload = bytes.subarray(offset + 8, offset + size);
      return children.length ? box(payload, ...children) : payload;
    }
    offset += size;
  }
  assert.fail(`Missing ${path.join("/")} box`);
}

for (const [numerator, denominator] of [[7, 3], [24000, 1001], [30000, 1001], [60000, 1001], [25, 2], [24, 1], [25, 1]] as const) {
  for (const explicitTrackClock of [false, true]) {
    it(`preserves nine rawvideo frames at ${numerator}/${denominator} fps (explicit track clock=${explicitTrackClock})`, async () => {
      const volume = Volume.fromJSON({
        "/in.gray": Buffer.from([20, 40, 60, 80, 100, 120, 140, 160, 180].flatMap(value => Array(4).fill(value)))
      });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x2",
          "-framerate", `${numerator}/${denominator}`, "-i", "/in.gray", "-fps_mode", "passthrough", "-c:v", "libx264",
          ...(explicitTrackClock ? ["-video_track_timescale", String(numerator * 2)] : []), "/out.mp4"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const bytes = volume.readFileSync("/out.mp4") as Buffer;
      const movie = box(bytes, "moov", "mvhd");
      const media = box(bytes, "moov", "trak", "mdia", "mdhd");
      const track = box(bytes, "moov", "trak", "tkhd");
      const timing = box(bytes, "moov", "trak", "mdia", "minf", "stbl", "stts");
      assert.equal(movie[0], 0);
      assert.equal(media[0], 0);
      assert.equal(track[0], 0);
      const movieScale = movie.readUInt32BE(12);
      const mediaScale = media.readUInt32BE(12);
      assert.ok(movieScale > 0 && mediaScale > 0);
      if (explicitTrackClock) assert.equal(mediaScale, numerator * 2);
      assert.equal(movie.readUInt32BE(16) * numerator, 9 * denominator * movieScale, "movie duration");
      assert.equal(track.readUInt32BE(20) * numerator, 9 * denominator * movieScale, "track duration in movie ticks");
      assert.equal(media.readUInt32BE(16) * numerator, 9 * denominator * mediaScale, "media duration");
      let count = 0;
      for (let index = 0; index < timing.readUInt32BE(4); index++) {
        count += timing.readUInt32BE(8 + index * 8);
        assert.equal(timing.readUInt32BE(12 + index * 8) * numerator, denominator * mediaScale, "frame interval");
      }
      assert.equal(count, 9);
      const sizes = box(bytes, "moov", "trak", "mdia", "minf", "stbl", "stsz");
      assert.equal(sizes.readUInt32BE(8), 9, "encoded sample count");
    });
  }
}
