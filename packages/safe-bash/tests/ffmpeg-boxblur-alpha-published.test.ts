import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = Buffer.from(Array.from({ length: 192 }, (_, i) => (i * 37 + Math.floor(i / 9)) % 256));
// Independent @ffmpeg/core 0.12.10 recording: 16x12 gray, default luma blur.
const blurredHash = "f05faf144204903d48f1b4c734ce7e8fe4e177023abbc3cef08212db4eb6a1c6";

async function run(filter: string, format = "rawvideo", pixels = input, pixelFormat = "gray") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", pixels);
    await writeFuseFile(fs, "/out", Buffer.from("KEEP"));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", pixelFormat,
        "-video_size", "16x12", "-framerate", "4", "-i", "/in", "-vf", filter,
        "-vsync", "0", "-pix_fmt", pixelFormat, "-f", format, "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), pixels);
    return { result, stderr, output: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally { await fs.destroy(); }
}

test("bundled boxblur accepts alpha aliases without changing grayscale luma", async () => {
  for (const options of ["ar=1", "ap=1", "alpha_radius=2", "alpha_power=2", "luma_radius=2",
    "ar=0:ap=0", "alpha_radius='min(w,h)/2':alpha_power=-1", "ar=6:ap=2147483647"]) {
    const { result, stderr, output } = await run(`boxblur=${options}`);
    assert.equal(result.exitCode, 0, `${options}: ${stderr}`);
    assert.equal(stderr, "");
    assert.equal(output.length, input.length);
    assert.equal(createHash("sha256").update(output).digest("hex"), blurredHash, options);
  }
  for (const filter of ["null", "boxblur=lr=0:ar=1:ap=2", "boxblur=lp=0:alpha_radius=2:alpha_power=1"]) {
    const { result, stderr, output } = await run(filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
  }
});

test("bundled boxblur validates alpha options even without an alpha plane", async () => {
  for (const [options, error] of [
    ["ar=-1", "Invalid alpha_param radius"], ["alpha_radius=7", "Invalid alpha_param radius"],
    ["ar=invalid", "Error when evaluating"], ["ap=-2", "out of range"],
    ["alpha_power=2147483648", "out of range"], ["ap=invalid", "Unable to parse option value"]
  ]) {
    const { result, stderr } = await run(`boxblur=lr=0:${options}`);
    assert.notEqual(result.exitCode, 0, options);
    assert.ok(stderr.includes(error!), stderr);
  }
});

test("bundled boxblur preserves grayscale frame timestamps and duration with alpha options", async () => {
  const { result, stderr, output } = await run("boxblur=ar=1:ap=1", "framemd5", Buffer.concat([input, input]));
  assert.equal(result.exitCode, 0, stderr);
  const lines = output.toString().trim().split("\n");
  assert.ok(lines.includes("#tb 0: 1/4"));
  assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(value => value.trim())), [
    ["0", "0", "0", "1", "192", "5c3b5e4b2ca7d27246097e1081f6b07a"],
    ["0", "1", "1", "1", "192", "5c3b5e4b2ca7d27246097e1081f6b07a"]
  ]);
});

test("bundled boxblur keeps the YUV control unchanged by alpha options", async () => {
  const pixels = Buffer.concat([input, input.subarray(0, 48), input.subarray(48, 96)]);
  const control = await run("boxblur=lr=2", "rawvideo", pixels, "yuv420p");
  assert.equal(control.result.exitCode, 0, control.stderr);
  const actual = await run("boxblur=lr=2:ar=1:ap=0", "rawvideo", pixels, "yuv420p");
  assert.equal(actual.result.exitCode, 0, actual.stderr);
  assert.equal(actual.output.length, pixels.length);
  assert.deepEqual(actual.output, control.output);
});
