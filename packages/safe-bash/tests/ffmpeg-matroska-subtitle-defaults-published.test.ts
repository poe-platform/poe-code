import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { parseMkv, parseMp4, parseMp4Boxes } from "@poe-code/mp4-ast";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

// Native FFmpeg 7.0.2: H.264, AAC, English default SubRip and French forced
// nondefault SubRip. Each subtitle has two cues, including accents and multiline text.
const input = readFileSync(new URL("./fixtures/matroska-subtitle-defaults.mkv", import.meta.url));
const source = parseMkv(input);

// Expected tkhd flags recorded from native FFmpeg 7.0.2 output.
for (const { name, maps, options, order, flags, forced } of [
  { name: "original mapping", maps: ["0"], options: [], order: [0, 1, 2, 3], flags: [3, 3, 3, 2] },
  { name: "reversed subtitles", maps: ["0:s:1", "0:s:0", "0:v", "0:a"], options: [], order: [3, 2, 0, 1], flags: [2, 3, 3, 3] },
  { name: "explicit overrides", maps: ["0"], options: ["-disposition:s:0", "default+forced", "-disposition:s:1", "0"], order: [0, 1, 2, 3], flags: [3, 3, 3, 2], forced: [0, 0, 1, 0] },
  { name: "single default subtitle", maps: ["0:v", "0:a", "0:s:0"], options: [], order: [0, 1, 2], flags: [3, 3, 3] },
  { name: "single nondefault subtitle", maps: ["0:v", "0:a", "0:s:1"], options: [], order: [0, 1, 3], flags: [3, 3, 3] }
]) {
  it(`preserves inherited Matroska defaults in MP4: ${name}`, async t => {
    assert.deepEqual(source.tracks.filter(track => track.type === "subtitle").map(track =>
      [track.disposition?.default, track.disposition?.forced ?? 0]), [[1, 0], [0, 1]]);
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in.mkv", input);
    let stdout = "", stderr = "";
    const context = { fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    };
    const result = await createFfmpegCommand({ limits: { maxInputBytes: 16384, maxOutputBytes: 65536 } }).execute({ ...context, command: "ffmpeg",
      args: ["-v", "error", "-y", "-i", "/in.mkv", ...maps.flatMap(map => ["-map", map]),
        "-c", "copy", "-c:s", "mov_text", "-video_track_timescale", "12000", ...options, "/out.mp4"]
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mkv")), input);
    const output = Buffer.from(await readFuseFile(fs, "/out.mp4"));
    const headers = parseMp4Boxes(output).find(box => box.type === "moov")!.children!
      .filter(box => box.type === "trak").map(box => box.children!.find(child => child.type === "tkhd")!);
    assert.deepEqual(headers.map(box => Buffer.from(box.payload).readUIntBE(1, 3)), flags);
    const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
      args: ["-v", "error", "-show_entries", "stream_disposition=default,forced", "-of", "json", "/out.mp4"] });
    assert.equal(probe.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout).streams.map((stream: { disposition: { default: number; forced: number } }) =>
      [stream.disposition.default, stream.disposition.forced]),
    flags.map((flag, index) => [flag & 1, forced?.[index] ?? source.tracks[order[index]!]!.disposition?.forced ?? 0]));
    const actual = parseMp4(output).tracks;
    assert.deepEqual(actual.map(track => [track.type, track.language]),
      order.map(index => [source.tracks[index]!.type, source.tracks[index]!.language]));
    for (const [index, track] of actual.entries()) {
      const original = source.tracks[order[index]!]!;
      if (track.type !== "subtitle") {
        assert.deepEqual(track.samples.map(sample => sample.data), original.samples.map(sample => sample.data));
        continue;
      }
      const cues = track.samples.filter(sample => sample.data.length);
      assert.deepEqual(cues.map(sample => [sample.pts / track.timescale, sample.duration / track.timescale,
        Buffer.from(sample.data).toString()]),
      original.samples.map(sample => [sample.pts / original.timescale, sample.duration / original.timescale,
        Buffer.from(sample.data).toString()]));
    }
  });
}

it("keeps bundled Matroska subtitle remuxing within the caller input limit", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in.mkv", input);
  let stderr = "", reserved = 0;
  const result = await createFfmpegCommand({ limits: { maxInputBytes: 1 } }).execute({
    command: "ffmpeg", args: ["-v", "error", "-i", "/in.mkv", "-map", "0", "-c", "copy", "-c:s", "mov_text", "/out.mp4"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 1, stderr);
  assert.ok(stderr.includes("input limit exceeded"), stderr);
  assert.equal(reserved, 0);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mkv")), input);
});
