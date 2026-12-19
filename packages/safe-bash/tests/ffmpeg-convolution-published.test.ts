import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, type FfmpegLimits } from "../src/commands/ffmpeg/index.js";

const input = Buffer.from("0001112040507f8090a0b4c0d2e7feff".repeat(4), "hex");
const identity = "convolution=0m=0 0 0 0 1 0 0 0 0";
const constant = "convolution=0m=0 0 0 0 0 0 0 0 0:0rdiv=1:0bias=16";

async function render(filter: string, format = "rawvideo", limits?: Partial<FfmpegLimits>) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "", reserved = 0, peak = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
    const result = await createFfmpegCommand({ limits: {
      memoryBytes: 256 * 1024 * 1024, maxInputBytes: 4096, maxOutputBytes: 4096,
      maxFileBytes: 4096, timeoutMs: 10000, ...limits
    } }).execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", "4x4", "-framerate", "2", "-i", "/in", "-vf", filter,
        "-frames:v", "4", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", format, "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) {
        reserved += bytes; peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.equal(reserved, 0);
    assert.equal(peak, 256 * 1024 * 1024 + 2 * 65536);
    return { result, stderr, output: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally { await fs.destroy(); }
}

// Exact byte models also recorded with the independent @ffmpeg/core runtime.
for (const [filter, expected] of [[identity, input], [constant, Buffer.alloc(64, 16)]] as const) {
  it(`bundled ${filter} preserves four gray frames and their timing`, async () => {
    const { result, stderr, output } = await render(filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, expected);

    const timed = await render(filter, "framecrc");
    assert.equal(timed.result.exitCode, 0, timed.stderr);
    const lines = timed.output.toString().trim().split("\n");
    assert.ok(lines.includes("#tb 0: 1/2"), timed.output.toString());
    assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line =>
      line.split(",").slice(0, 5).map(value => Number(value.trim()))),
    [0, 1, 2, 3].map(pts => [0, pts, pts, 1, 16]));
  });
}

it("bundled convolution accepts signed kernel coefficients", async () => {
  const { result, stderr, output } = await render("convolution=0m=0 0 0 0 -1 0 0 0 0:0rdiv=1:0bias=255");
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(output.length, 64);
});

for (const [limits, error] of [
  [{ maxInputBytes: 63 }, "input limit exceeded"],
  [{ maxOperations: 1 }, "operation limit exceeded"]
] as const) {
  it(`bundled convolution respects ${error}`, async () => {
    const { result, stderr, output } = await render(identity, "rawvideo", limits);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(error), stderr);
    assert.equal(output.toString(), "keep");
  });
}

it("bundled convolution respects the output file limit", async () => {
  const { result, stderr, output } = await render(constant, "rawvideo", { maxFileBytes: 63 });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("file write limit exceeded"), stderr);
  assert.ok(output.length <= 63);
});
