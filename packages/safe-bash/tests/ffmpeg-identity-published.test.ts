import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function run(main: Buffer, reference: Buffer, width = 8, height = 8,
  graph = "[0:v][1:v]identity[out]", logLevel = "info") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", main);
    await writeFuseFile(fs, "/in2", reference);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", logLevel, "-y", ...["/in", "/in2"].flatMap(path => [
        "-f", "rawvideo", "-pixel_format", "gray", "-video_size", `${width}x${height}`,
        "-framerate", "4", "-i", path
      ]), "-filter_complex", graph, "-map", "[out]", "-fps_mode", "passthrough",
      "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), reference);
    return { result, stderr, bytes: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally { await fs.destroy(); }
}

// FFmpeg 7.0.2: identical nonconstant gray frames are unchanged, with score 1.
for (const [width, height, frames] of [[8, 8, 4], [32, 24, 4], [32, 24, 12]] as const) {
  it(`preserves ${frames} paired ${width}x${height} frames and reports identity`, async () => {
    const input = Buffer.from(Array.from({ length: width * height * frames }, (_, i) =>
      (13 * (i % width) + 29 * (Math.floor(i / width) % height) + 37 * Math.floor(i / (width * height))) % 256));
    const output = await run(input, input, width, height);
    assert.equal(output.result.exitCode, 0, output.stderr);
    assert.deepEqual(output.bytes, input);
    assert.ok(output.stderr.includes("identity Y:1.000000 average:1.000000 min:1.000000 max:1.000000"), output.stderr);
  });
}

it("counts equal samples per frame and preserves metadata through downstream filters", async () => {
  const main = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
  const reference = Buffer.from([1, 9, 3, 9, 5, 6, 7, 8]);
  const output = await run(main, reference, 2, 2,
    "[0:v][1:v]identity,metadata=mode=print[out]");
  assert.equal(output.result.exitCode, 0, output.stderr);
  assert.deepEqual(output.bytes, main);
  assert.ok(output.stderr.includes("identity Y:0.750000 average:0.750000 min:0.500000 max:1.000000"), output.stderr);
  for (const score of ["0.500000", "1.000000"]) {
    assert.ok(output.stderr.includes(`lavfi.identity.identity.Y=${score}`), output.stderr);
    assert.ok(output.stderr.includes(`lavfi.identity.identity_avg=${score}`), output.stderr);
  }
});

it("uses pad order and honors the log level with a named filter", async () => {
  const main = Buffer.from([1, 2, 3, 4]);
  const reference = Buffer.from([9, 8, 7, 6]);
  const output = await run(main, reference, 2, 2, "[1:v:0][0:v:0]identity@compare[out]", "error");
  assert.equal(output.result.exitCode, 0, output.stderr);
  assert.deepEqual(output.bytes, reference);
  assert.equal(output.stderr, "");
});
