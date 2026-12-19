import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand, createFfprobeCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

function pictures(values: readonly number[]) {
  return values.map(value => Buffer.concat([Buffer.alloc(1024, value), Buffer.alloc(2048, 128)]));
}
function y4m(values: readonly number[]) {
  return Buffer.concat([Buffer.from("YUV4MPEG2 W32 H32 F10:1 Ip A1:1 C444\n"),
    ...pictures(values).flatMap(frame => [Buffer.from("FRAME\n"), frame])]);
}
const main = y4m([20, 50, 65, 100, 140, 170, 180, 205, 221]);
const alpha = y4m([20, 50, 50, 100, 140, 170, 170, 205, 221]);
const args = ["-v", "error", "-y", "-i", "/work/a.y4m", "-i", "/work/b.y4m",
  "-filter_complex", "[0:v][1:v]unpremultiply[out]", "-map", "[out]", "-fps_mode", "passthrough",
  "-pix_fmt", "yuv444p", "-f", "rawvideo", "/work/out"];

test("bundled ffmpeg unpremultiplies nine YUV frames using a separate alpha plane", async t => {
  const fs = await fixture({ "a.y4m": main, "b.y4m": alpha });
  t.after(() => fs.destroy());
  const result = await run("ffmpeg", args, { fs, commands: [createFfmpegCommand()] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  // FFmpeg's limited-range YUV kernel retains the luma offset and neutral chroma.
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/out")),
    Buffer.concat(pictures([67, 189, 255, 230, 241, 247, 255, 251, 252])));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/a.y4m")), main);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/b.y4m")), alpha);
});

const raw = ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "4x4", "-framerate", "4"];
for (const filter of ["unpremultiply", "unpremultiply=planes=1"]) {
  test(`bundled ffmpeg ${filter} matches recorded FFmpeg 7.0.2 gray output`, async t => {
    const fs = await fixture({
      "main": Buffer.concat([30, 50, 70].map(value => Buffer.alloc(16, value))),
      "alpha": Buffer.concat([64, 128, 192].map(value => Buffer.alloc(16, value)))
    });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "error", ...raw, "-i", "main", ...raw, "-i", "alpha",
      "-filter_complex", `[0:v][1:v]${filter}[out]`, "-map", "[out]", "-fps_mode", "passthrough",
      "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"], { fs, commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdoutBytes, Buffer.concat([119, 99, 92].map(value => Buffer.alloc(16, value))));
  });
}

for (const command of [createFfmpegCommand(), createFfprobeCommand()]) {
  test(`bundled ${command.name} lists unpremultiply as N->V`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const result = await run(command.name, ["-filters"], { fs, commands: [command] });
    assert.equal(result.exitCode, 0, result.stderr);
    const line = result.stdout.split("\n").find(line => line.includes(" unpremultiply "));
    assert.ok(line?.includes("N->V"), line);
  });
}

for (const [filter, expected] of [
  ["unpremultiply", [30, 50, 255, 127]],
  ["unpremultiply=planes=0", [30, 50, 200, 64]]
] as const) {
  test(`bundled ffmpeg ${filter} preserves zero-alpha pixels and clips overflow`, async t => {
    const fs = await fixture({ "main": Buffer.from([30, 50, 200, 64]), "alpha": Buffer.from([0, 255, 64, 128]) });
    t.after(() => fs.destroy());
    const input = ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x2"];
    const result = await run("ffmpeg", ["-v", "error", ...input, "-i", "main", ...input, "-i", "alpha",
      "-filter_complex", `[0:v][1:v]${filter}[out]`, "-map", "[out]", "-fps_mode", "passthrough",
      "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"], { fs, commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdoutBytes, Buffer.from(expected));
  });
}

for (const [filter, expected] of [
  ["null", "4080c0ff4080c0800a141e00ff002040"],
  ["unpremultiply=inplace=1", "4080c0ff7fffff800a141e00ff007f40"]
] as const) {
  test(`bundled ffmpeg preserves single-stream ${filter} behavior`, async t => {
    const fs = await fixture({ "input": Buffer.from("4080c0ff4080c0800a141e00ff002040", "hex") });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba",
      "-video_size", "2x2", "-framerate", "4", "-i", "input", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "pipe:1"],
    { fs, commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    // FFmpeg 8.0.1 Wasm retains alpha 128; RGB uses integer division and saturation.
    // Alpha zero retains its original RGB channels.
    assert.equal(result.stdoutBytes.toString("hex"), expected);
  });
}

for (const [limit, message] of [["maxInputBytes", "input limit exceeded"], ["maxFileBytes", "file write limit exceeded"]] as const) {
  test(`bundled unpremultiply enforces ${limit}`, async t => {
    const fs = await fixture({ "a.y4m": main, "b.y4m": alpha });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", args, { fs,
      commands: [createFfmpegCommand({ limits: { [limit]: 1024 } })] });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(message), result.stderr);
  });
}

test("unpremultiply admits the Wasm memory ceiling before reading input", async t => {
  const fs = await fixture({ "a.y4m": main, "b.y4m": alpha });
  t.after(() => fs.destroy());
  const rejected = new Error("memory rejected");
  let read = false;
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: args.map(value => value === "/work/a.y4m" ? "pipe:0" : value),
    fs, cwd: "/work", env: {}, signal: new AbortController().signal,
    stdin: (async function* () { read = true; yield main; })(),
    stdout: { async write() { assert.fail("unexpected output"); } }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw rejected; } }
  })), error => error === rejected);
  assert.equal(read, false);
});

for (const stop of ["cancellation", "processing budget"]) {
  test(`unpremultiply stops on ${stop} and releases its memory reservation`, async t => {
    const fs = await fixture({ "a.y4m": main, "b.y4m": alpha });
    t.after(() => fs.destroy());
    const controller = new AbortController();
    const reason = new Error(stop);
    let reserved = 0, peak = 0, output = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...args.slice(0, -1), "pipe:1"], fs, cwd: "/work", env: {},
      signal: controller.signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        output += bytes.length;
        if (stop === "cancellation") controller.abort(reason);
      } }, stderr: { async write() {} },
      checkBudget() { if (stop === "processing budget" && output) throw reason; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes; peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.ok(output > 0);
    assert.ok(peak >= 512 * 1024 * 1024);
    assert.equal(reserved, 0);
  });
}
