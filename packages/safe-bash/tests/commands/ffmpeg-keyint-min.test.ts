import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand, createFfprobeCommand } from "../../src/commands/ffmpeg/index.js";
import type { CommandDefinition } from "../../src/contracts/index.js";
import { fixture } from "./helpers.js";

const input = Buffer.concat(Array.from({ length: 8 }, (_, i) =>
  Buffer.concat([Buffer.alloc(1024, 16 + 12 * i), Buffer.alloc(512, 128)])));
const args = ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv420p",
  "-video_size", "32x32", "-framerate", "4", "-i", "/in"];

for (const codec of ["libx264", "h264"]) {
  test(`bundled ffmpeg ${codec} applies the minimum keyframe interval without shortening the GOP`, async t => {
    const fs = await fixture({ "/in": input });
    t.after(() => fs.destroy());
    const result = await execute(createFfmpegCommand(), [...args, "-c:v", codec, "-keyint_min", "2", "-f", "mp4", "/out"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const bytes = Buffer.from(await readFuseFile(fs, "/out"));
    assert.ok(bytes.includes(" keyint_min=2 "), "x264 receives the requested minimum");
    assert.ok(bytes.includes(" keyint=250 "), "maximum GOP remains unchanged");
    const probe = await execute(createFfprobeCommand(), ["-show_frames", "-show_entries", "frame=key_frame", "-of", "json", "/out"], fs);
    assert.equal(probe.exitCode, 0, probe.stderr);
    const frames = JSON.parse(probe.stdout).frames as { key_frame: number }[];
    assert.equal(frames.length, 8);
    assert.deepEqual(frames.flatMap((frame, i) => frame.key_frame ? [i] : []), [0]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}

test("bundled ffmpeg scopes minimum intervals to each output and honors scene changes and clamping", async t => {
  // Four independent scenes, each held for two frames. Fixed seeds keep pixels reproducible.
  const scenes = Buffer.concat(Array.from({ length: 8 }, (_, i) => {
    let seed = 1 + Math.floor(i / 2);
    const luma = Buffer.alloc(1024);
    for (let j = 0; j < luma.length; j++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      luma[j] = 16 + (seed >>> 24) % 220;
    }
    return Buffer.concat([luma, Buffer.alloc(512, 128)]);
  }));
  const fs = await fixture({ "/in": scenes });
  t.after(() => fs.destroy());
  const result = await execute(createFfmpegCommand(), [...args,
    "-c:v", "libx264", "-bf", "0", "-keyint_min", "2", "/two.mp4",
    "-c:v", "libx264", "-bf", "0", "/default.mp4",
    "-c:v", "libx264", "-bf", "0", "-g", "6", "-keyint_min", "100", "/clamped.mp4"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  for (const [path, minimum, maximum, keys] of [
    ["/two.mp4", 2, 250, [0, 2, 4, 6]],
    ["/default.mp4", 4, 250, [0, 4]],
    ["/clamped.mp4", 4, 6, [0, 4]]
  ] as const) {
    const bytes = Buffer.from(await readFuseFile(fs, path));
    assert.ok(bytes.includes(` keyint_min=${minimum} `), path);
    assert.ok(bytes.includes(` keyint=${maximum} `), path);
    const probe = await execute(createFfprobeCommand(), ["-show_frames", "-show_entries", "frame=key_frame", "-of", "json", path], fs);
    assert.equal(probe.exitCode, 0, probe.stderr);
    const frames = JSON.parse(probe.stdout).frames as { key_frame: number }[];
    assert.equal(frames.length, 8);
    assert.deepEqual(frames.flatMap((frame, i) => frame.key_frame ? [i] : []), keys, path);
  }
});

for (const value of ["invalid", "", "2147483648", "-2147483649"]) {
  test(`bundled ffmpeg rejects invalid -keyint_min ${JSON.stringify(value)} without replacing output`, async t => {
    const fs = await fixture({ "/in": input, "/out": "keep" });
    t.after(() => fs.destroy());
    const result = await execute(createFfmpegCommand(), [...args, "-c:v", "libx264", "-keyint_min", value, "-f", "mp4", "/out"], fs);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("keyint_min"), result.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "keep");
  });
}

test("bundled ffmpeg rejects a missing minimum keyframe interval before writing output", async t => {
  const fs = await fixture({ "/in": input, "/out": "keep" });
  t.after(() => fs.destroy());
  const result = await execute(createFfmpegCommand(), [...args, "-f", "mp4", "/out", "-keyint_min"], fs);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("option 'keyint_min'"), result.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "keep");
});

test("bundled ffmpeg retains frame and input limits with a minimum keyframe interval", async t => {
  const fs = await fixture({ "/in": input });
  t.after(() => fs.destroy());
  const encode = [...args, "-c:v", "libx264", "-keyint_min", "2", "-frames:v", "4", "-f", "mp4", "/out"];
  const result = await execute(createFfmpegCommand(), encode, fs);
  assert.equal(result.exitCode, 0, result.stderr);
  const probe = await execute(createFfprobeCommand(), ["-count_frames", "-show_entries", "stream=nb_read_frames", "-of", "json", "/out"], fs);
  assert.equal(probe.exitCode, 0, probe.stderr);
  assert.equal(JSON.parse(probe.stdout).streams[0].nb_read_frames, "4");
  const limited = await execute(createFfmpegCommand({ limits: { maxInputBytes: 1024 } }), encode, fs);
  assert.notEqual(limited.exitCode, 0);
  assert.ok(limited.stderr.includes("input limit exceeded"), limited.stderr);
});

async function execute(command: CommandDefinition, args: string[], fs: Awaited<ReturnType<typeof fixture>>) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await command.execute({ command: command.name, args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}
