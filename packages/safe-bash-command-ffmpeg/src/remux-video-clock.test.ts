import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg n7.0.2 remux: three H.264 packets at 0, .1, .4 seconds.
const input = readFileSync(new URL("./fixtures/remux-vfr-clock.mp4", import.meta.url));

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

for (const [name, options, timescale, deltas, movieScale] of [
  ["default", [], 16000, [1600, 4800, 1600], 1000],
  ["zero", ["-video_track_timescale", "0"], 16000, [1600, 4800, 1600], 1000],
  ["movie clock", ["-movie_timescale", "600"], 16000, [1600, 4800, 1600], 600],
  ["faststart", ["-movflags", "+faststart"], 16000, [1600, 4800, 1600], 1000],
  ["metadata", ["-metadata", "title=Clock test"], 16000, [1600, 4800, 1600], 1000],
  ["explicit", ["-video_track_timescale", "90000"], 90000, [9000, 27000, 9000], 1000],
  ["explicit low clock", ["-video_track_timescale", "1001"], 1001, [100, 300, 100], 1000]
] as const) {
  it(`remuxes VFR video with the ${name} track clock`, async () => {
    const volume = Volume.fromJSON({ "/in": input });
    const args = ["-v", "error", "-y", "-i", "/in", "-map", "0:v:0", "-c:v", "copy", ...options, "-f", "mp4", "/out"];
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const bytes = volume.readFileSync("/out") as Buffer;
    const movie = box(bytes, "moov", "mvhd");
    const media = box(bytes, "moov", "trak", "mdia", "mdhd");
    const timing = box(bytes, "moov", "trak", "mdia", "minf", "stbl", "stts");
    assert.equal(movie[0], 0);
    assert.equal(media[0], 0);
    assert.equal(movie.readUInt32BE(12), movieScale);
    assert.equal(movie.readUInt32BE(16), movieScale / 2);
    assert.equal(media.readUInt32BE(12), timescale);
    const durations: number[] = [];
    for (let i = 0; i < timing.readUInt32BE(4); i++) {
      durations.push(...Array<number>(timing.readUInt32BE(8 + i * 8)).fill(timing.readUInt32BE(12 + i * 8)));
    }
    assert.deepEqual(durations, deltas);
    // Recover packet times directly from the stored table, independently of our demuxer.
    let dts = 0;
    const seconds = durations.map(duration => { const time = dts / timescale; dts += duration; return time; });
    for (const [i, expected] of [0, 0.1, 0.4].entries()) assert.ok(Math.abs(seconds[i]! - expected) < 1 / timescale);
    assert.equal(media.readUInt32BE(16), dts);
    const track = parseMp4(bytes).tracks[0]!;
    assert.deepEqual(track.samples.map(sample => sample.data), parseMp4(input).tracks[0]!.samples.map(sample => sample.data));
    assert.deepEqual(track.samples.map(sample => sample.pts / track.timescale), seconds);
    if (name === "metadata") assert.equal(parseMp4(bytes).metadata?.title, "Clock test");
    if (name === "faststart") assert.ok(bytes.indexOf("moov") < bytes.indexOf("mdat"));
  });
}

it("uses the default video clock in synchronous remuxes", () => {
  const volume = Volume.fromJSON({ "/in": input });
  assert.equal(evalSyncFfmpeg(["-y", "-i", "/in", "-c", "copy", "-f", "mp4", "/out"], undefined,
    path => volume.readFileSync(path) as Buffer,
    (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
  assert.equal(box(volume.readFileSync("/out") as Buffer, "moov", "trak", "mdia", "mdhd").readUInt32BE(12), 16000);
});
