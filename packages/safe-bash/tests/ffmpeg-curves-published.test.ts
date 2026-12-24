import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, type FfmpegLimits } from "../src/commands/ffmpeg/index.js";

const input = Buffer.alloc(192, Buffer.from("0001112040507f8090a0b4c0d2e7feff", "hex"));

async function render(filter: string, format = "rawvideo", limits?: Partial<FfmpegLimits>) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  let reserved = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
    const result = await createFfmpegCommand({ limits: {
      maxInputBytes: 4096, maxOutputBytes: 4096, maxFileBytes: 4096, ...limits
    } }).execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
        "-video_size", "4x4", "-framerate", "2", "-i", "/in", "-vf", filter,
        "-frames:v", "4", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", format, "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.equal(reserved, 0);
    return { result, stderr, output: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally { await fs.destroy(); }
}

// RGB24 controls recorded with independent @ffmpeg/core WASM: four 4x4 frames at 2 fps.
for (const filter of ["null", "curves=all=0/0 1/1", "curves=all=0/0 1/0", "curves=preset=negative"]) {
  test(`bundled ffmpeg applies ${filter} without changing frame count or timing`, async () => {
    const { result, stderr, output } = await render(filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(output.length, input.length);
    if (filter === "curves=all=0/0 1/0") assert.deepEqual(output, Buffer.alloc(192));
    else if (filter === "curves=preset=negative") {
      // Interpolation rounding can differ across FFmpeg versions; endpoints are exact.
      assert.notDeepEqual(output, input);
      for (let i = 0; i < input.length; i++) {
        if (input[i] === 0) assert.equal(output[i], 255);
        if (input[i] === 255) assert.equal(output[i], 0);
      }
    } else assert.deepEqual(output, input);

    const timing = await render(filter, "framemd5");
    assert.equal(timing.result.exitCode, 0, timing.stderr);
    const text = timing.output.toString();
    assert.ok(text.includes("#tb 0: 1/2\n"), text);
    assert.deepEqual(text.split("\n").filter(line => line && !line.startsWith("#"))
      .map(line => line.split(",").map(field => field.trim())),
    Array.from({ length: 4 }, (_, frame) => ["0", String(frame), String(frame), "1", "48",
      createHash("md5").update(output.subarray(frame * 48, (frame + 1) * 48)).digest("hex")]));
  });
}

for (const [limits, message] of [
  [{ maxInputBytes: 191 }, "input limit exceeded"],
  [{ maxOperations: 1 }, "operation limit exceeded"]
] as const) {
  test(`bundled curves respects ${message} and preserves output`, async () => {
    const { result, stderr, output } = await render("curves=all=0/0 1/0", "rawvideo", limits);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(message), stderr);
    assert.equal(output.toString(), "keep");
  });
}

test("bundled curves enforces the output file budget", async () => {
  const { result, stderr, output } = await render("curves=all=0/0 1/0", "rawvideo", { maxFileBytes: 191 });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("file write limit exceeded"), stderr);
  assert.ok(output.length <= 191);
});

test("bundled curves respects the caller's memory admission limit", async () => {
  const fs = createMemoryFuseFileSystem();
  const exceeded = new Error("memory limit exceeded");
  let requested = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
    await assert.rejects(async () => createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-y", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "4x4",
        "-framerate", "2", "-i", "/in", "-vf", "curves=all=0/0 1/0", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
      memoryBudget: { reserve(bytes) { requested = bytes; throw exceeded; } }
    }), error => error === exceeded);
    assert.ok(requested > 1024 * 1024);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "keep");
  } finally { await fs.destroy(); }
});
