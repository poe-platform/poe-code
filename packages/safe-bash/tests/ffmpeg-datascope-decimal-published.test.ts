import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, type FfmpegLimits } from "../src/commands/ffmpeg/index.js";

async function render(suffix: string, limits?: Partial<FfmpegLimits>) {
  const fs = createMemoryFuseFileSystem();
  const input = Uint8Array.from({ length: 8 * 6 * 4 }, (_, i) =>
    (29 * i + 17 * Math.floor(i / 5)) % 256);
  const errors: Uint8Array[] = [];
  let reserved = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
    const result = await createFfmpegCommand(limits ? { limits } : {}).execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgba",
        "-video_size", "8x6", "-framerate", "4", "-i", "/in", "-vf",
        `datascope=size=192x128${suffix}`, "-frames:v", "1", "-pix_fmt", "rgba",
        "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    assert.equal(reserved, 0);
    return { result, stderr: Buffer.concat(errors).toString(), output: await readFuseFile(fs, "/out") };
  } finally { await fs.destroy(); }
}

// Complete RGBA output hashes recorded with @ffmpeg/core 0.12.10 (FFmpeg 5.1.4).
// FFmpeg n7.0.2 vf_datascope.c retains the same decimal glyphs and cell spacing.
for (const [suffix, hash] of [
  ["", "a910ab72a4a28745eaa2878c7db067298d743be5d7d5321018af055b5967dafe"],
  [":format=hex", "a910ab72a4a28745eaa2878c7db067298d743be5d7d5321018af055b5967dafe"],
  [":format=dec", "9d8f1cbb97bef2e2b6de423869ca624500fe8daba3d3b6ef02b0a2d238a77dcc"],
  [":format=1", "9d8f1cbb97bef2e2b6de423869ca624500fe8daba3d3b6ef02b0a2d238a77dcc"],
  [":format=dec:mode=color", "c92b8ff2a1e857844609f9af2871f48fd396f740564d6793a69d941275831b04"]
] as const) {
  it(`bundled datascope${suffix} matches recorded RGBA readouts`, async () => {
    const { result, stderr, output } = await render(suffix);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(output.length, 192 * 128 * 4);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
  });
}

for (const [suffix, limits, error] of [
  [":format=invalid", undefined, "format"],
  [":format=dec", { maxInputBytes: 191 }, "input limit exceeded"]
] as const) {
  it(`bundled datascope${suffix} preserves output on ${error}`, async () => {
    const { result, stderr, output } = await render(suffix, limits);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(error), stderr);
    assert.equal(new TextDecoder().decode(output), "keep");
  });
}

it("bundled decimal datascope enforces the output file limit", async () => {
  const { result, stderr, output } = await render(":format=dec", { maxFileBytes: 98303 });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("file write limit exceeded"), stderr);
  assert.ok(output.length <= 98303);
});
