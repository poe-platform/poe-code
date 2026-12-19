import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createSyntheticMp4, decodeH264Samples, parseMp4, serializeMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";

// Read stored box fields directly: the media parser can repair inconsistent durations.
function box(bytes: Buffer, ...path: string[]): Buffer | undefined {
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
  return undefined;
}

const source = parseMp4(createSyntheticMp4({ width: 16, height: 16, fps: 20, frameCount: 48, includeAudio: false }));
const input = serializeMp4({ ...source, tracks: source.tracks.map(track => ({ ...track,
  editList: [{ segmentDuration: 2.4 * source.timescale, mediaTime: 0, mediaRateInteger: 1, mediaRateFraction: 0 }]
})) });

for (const seek of [false, true]) {
  for (const rate of [undefined, 20, 10]) {
    it(`writes one second of movie, edit and media timing with seek=${seek}, rate=${rate ?? "input"}`, async () => {
      const volume = Volume.fromJSON({ "/in.mp4": Buffer.from(input) });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", ...(seek ? ["-ss", "0.5"] : []), "-i", "/in.mp4", "-t", "1",
          ...(rate ? ["-r", String(rate)] : []), "-c:v", "libx264", "-an", "/out.mp4"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      const bytes = volume.readFileSync("/out.mp4") as Buffer;
      const movie = box(bytes, "moov", "mvhd")!;
      const media = box(bytes, "moov", "trak", "mdia", "mdhd")!;
      const edits = box(bytes, "moov", "trak", "edts", "elst");
      const timing = box(bytes, "moov", "trak", "mdia", "minf", "stbl", "stts")!;
      assert.equal(movie.readUInt32BE(16) / movie.readUInt32BE(12), 1, "movie duration");
      assert.equal(media.readUInt32BE(16) / media.readUInt32BE(12), 1, "media duration");
      if (edits) {
        assert.equal(edits.readUInt32BE(4), 1, "edit count");
        assert.equal(edits.readUInt32BE(8) / movie.readUInt32BE(12), 1, "edit duration");
        assert.equal(edits.readInt32BE(12), 0, "edit media time");
      }
      let count = 0, ticks = 0;
      for (let i = 0; i < timing.readUInt32BE(4); i++) {
        count += timing.readUInt32BE(8 + i * 8);
        ticks += timing.readUInt32BE(8 + i * 8) * timing.readUInt32BE(12 + i * 8);
      }
      assert.equal(count, rate ?? 20);
      assert.equal(ticks / media.readUInt32BE(12), 1, "sample duration");
      const track = parseMp4(bytes).tracks[0]!;
      const frames = [...decodeH264Samples(track.samples, track.codecDescriptions, track.width!, track.height!, track.timescale)];
      assert.deepEqual(frames.map(frame => frame.ptsSeconds), Array.from({ length: count }, (_, i) => i / count));
    });
  }
}

it("retains the full visible span after a positive filtered timestamp offset", async () => {
  const volume = Volume.fromJSON({ "/in.mp4": Buffer.from(input) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-i", "/in.mp4", "-vf", "setpts=PTS+0.5/TB", "-c:v", "libx264", "-an", "/out.mp4"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  const bytes = volume.readFileSync("/out.mp4") as Buffer;
  const movie = box(bytes, "moov", "mvhd")!;
  const media = box(bytes, "moov", "trak", "mdia", "mdhd")!;
  const edits = box(bytes, "moov", "trak", "edts", "elst")!;
  assert.equal(movie.readUInt32BE(16) / movie.readUInt32BE(12), 2.9);
  assert.equal(media.readUInt32BE(16) / media.readUInt32BE(12), 2.4);
  assert.equal(edits.readUInt32BE(4), 2);
  assert.equal(edits.readUInt32BE(8) / movie.readUInt32BE(12), 0.5);
  assert.equal(edits.readInt32BE(12), -1);
  assert.equal(edits.readUInt32BE(20) / movie.readUInt32BE(12), 2.4);
  assert.equal(edits.readInt32BE(24), 0);
  const track = parseMp4(bytes).tracks[0]!;
  const frames = [...decodeH264Samples(track.samples, track.codecDescriptions, track.width!, track.height!, track.timescale)];
  assert.deepEqual(frames.map(frame => frame.ptsSeconds), Array.from({ length: 48 }, (_, i) => i / 20));
});
