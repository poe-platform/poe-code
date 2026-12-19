import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand, createFfprobeCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

const input = Buffer.concat(Array.from({ length: 8 }, (_, i) =>
  Buffer.concat([Buffer.alloc(1024, 16 + 12 * i), Buffer.alloc(512, 128)])));
const args = ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv420p",
  "-video_size", "32x32", "-framerate", "4", "-i", "/in"];
const commands = [createFfmpegCommand(), createFfprobeCommand()];

for (const codec of ["libx264", "h264"]) {
  test(`bundled ffmpeg ${codec} disables scene cuts and retains all eight input frames`, async t => {
    const fs = await fixture({ "/in": input });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", [...args, "-c:v", codec, "-sc_threshold", "0", "-f", "mp4", "/out"], { fs, commands });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(Buffer.from(await readFuseFile(fs, "/out")).includes(" scenecut=0 "));
    const probe = await run("ffprobe", ["-count_frames", "-show_entries", "stream=nb_read_frames", "-of", "json", "/out"], { fs, commands });
    assert.equal(probe.exitCode, 0, probe.stderr);
    assert.equal(JSON.parse(probe.stdout).streams[0].nb_read_frames, "8");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}

test("bundled ffmpeg scopes scene thresholds per output and preserves explicit keyframes", async t => {
  // A sharp cut after four frames, well below the requested 100-frame GOP.
  const cut = Buffer.concat(Array.from({ length: 8 }, (_, i) =>
    Buffer.concat([Buffer.alloc(1024, i < 4 ? 16 : 235), Buffer.alloc(512, 128)])));
  const fs = await fixture({ "/in": cut });
  t.after(() => fs.destroy());
  const result = await run("ffmpeg", [...args,
    "-c:v", "libx264", "-bf", "0", "-g", "100", "-sc_threshold", "0", "/disabled.mp4",
    "-c:v", "libx264", "-bf", "0", "-g", "100", "-sc_threshold", "17", "/enabled.mp4",
    "-c:v", "libx264", "-bf", "0", "-g", "100", "-sc_threshold", "0", "-force_key_frames", "1", "/forced.mp4",
    "-c:v", "libx264", "-bf", "0", "-g", "100", "/default.mp4",
    "-c:v", "libx264", "-bf", "0", "-g", "100", "-sc_threshold", "-1", "/negative.mp4"], { fs, commands });
  assert.equal(result.exitCode, 0, result.stderr);
  for (const [path, threshold, keys] of [
    ["/disabled.mp4", 0, [0]], ["/enabled.mp4", 17, [0, 4]],
    ["/forced.mp4", 0, [0, 4]], ["/default.mp4", 40, [0, 4]], ["/negative.mp4", 40, [0, 4]]
  ] as const) {
    const bytes = Buffer.from(await readFuseFile(fs, path));
    assert.ok(bytes.includes(` scenecut=${threshold} `), path);
    assert.ok(bytes.includes(" keyint=100 "), path);
    const probe = await run("ffprobe", ["-show_frames", "-show_entries", "frame=key_frame", "-of", "json", path], { fs, commands });
    assert.equal(probe.exitCode, 0, probe.stderr);
    const frames = JSON.parse(probe.stdout).frames as { key_frame: number }[];
    assert.equal(frames.length, 8);
    assert.deepEqual(frames.flatMap((frame, i) => frame.key_frame ? [i] : []), keys, path);
  }
});

for (const value of ["invalid", "", "2147483648", "-2147483649"]) {
  test(`bundled ffmpeg rejects invalid -sc_threshold ${JSON.stringify(value)} without replacing output`, async t => {
    const fs = await fixture({ "/in": input, "/out": "keep" });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", [...args, "-c:v", "libx264", "-sc_threshold", value, "-f", "mp4", "/out"], { fs, commands });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("sc_threshold"), result.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "keep");
  });
}

test("bundled ffmpeg rejects a missing scene threshold before writing output", async t => {
  const fs = await fixture({ "/in": input, "/out": "keep" });
  t.after(() => fs.destroy());
  const result = await run("ffmpeg", [...args, "-f", "mp4", "/out", "-sc_threshold"], { fs, commands });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("sc_threshold"), result.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "keep");
});

test("bundled ffmpeg retains frame selection and input limits with scene thresholds", async t => {
  const fs = await fixture({ "/in": input, "/limited.mp4": "keep" });
  t.after(() => fs.destroy());
  const encode = [...args, "-c:v", "libx264", "-sc_threshold", "0", "-frames:v", "2"];
  const result = await run("ffmpeg", [...encode, "/out.mp4"], { fs, commands });
  assert.equal(result.exitCode, 0, result.stderr);
  const probe = await run("ffprobe", ["-count_frames", "-show_entries", "stream=nb_read_frames", "-of", "json", "/out.mp4"], { fs, commands });
  assert.equal(probe.exitCode, 0, probe.stderr);
  assert.equal(JSON.parse(probe.stdout).streams[0].nb_read_frames, "2");
  const limited = await run("ffmpeg", [...encode, "/limited.mp4"], { fs,
    commands: [createFfmpegCommand({ limits: { maxInputBytes: 1024 } })] });
  assert.notEqual(limited.exitCode, 0);
  assert.ok(limited.stderr.includes("input limit exceeded"), limited.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/limited.mp4")).toString(), "keep");
});
