import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

async function run(input: Buffer, format: string, size: string, filter: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
        "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
        "-pix_fmt", format, "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length);
    return output;
  } finally {
    await fs.destroy();
  }
}

test("unsharp applies alpha amount and each kernel dimension independently", async () => {
  // One 16x16 YUVA420P frame with a full-resolution 256-byte alpha plane.
  // Luma/chroma match the FFmpeg 5.1.4 recording. Alpha expectations use an
  // independent 2D binomial convolution: repeat edges, round the normalized
  // blur once, then clip original + amount * (original - blur). FFmpeg 5.1.4
  // also omitted alpha state allocation, so its alpha recording is invalid.
  const input = Buffer.concat(([[16, 31], [8, 71], [8, 113], [16, 47]] as const).map(([width, seed]) =>
    Buffer.from(Array.from({ length: width * width }, (_, i) =>
      (i * 37 + Math.floor(i / width) * 19 + seed) % 256))));
  const baseline = await run(input, "yuva420p", "16x16", "unsharp");
  assert.equal(createHash("sha256").update(baseline).digest("hex"),
    "f549a47b8ab22cbe0d4bd7d037c932c5e425881809d58254bb60658a3c29a390");
  assert.deepEqual(baseline.subarray(256), input.subarray(256));
  let previous = baseline;
  for (const [options, alias, hash, changed] of [
    ["alpha_amount=1", "aa=1", "7cfadcb7036fef4b9c601433a0bba888392caf47fb2e75a13b2783d68a753eeb", 248],
    ["alpha_msize_x=3:alpha_amount=1", "ax=3:aa=1", "4a8492a9e1bc93c9bda401d637872f04534cf1df2088b4ff16fbc7db04eadda5", 129],
    ["alpha_msize_y=3:alpha_amount=1", "ay=3:aa=1", "d64a306f954cfc8610521b31d5a9247bb56b6a49535afd453603469645a0dbcc", 125]
  ] as const) {
    const output = await run(input, "yuva420p", "16x16", `unsharp=${options}`);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
    assert.deepEqual(output.subarray(0, 384), baseline.subarray(0, 384));
    assert.equal(output.subarray(384).filter((value, i) => value !== previous[384 + i]).length, changed);
    assert.deepEqual(await run(input, "yuva420p", "16x16", `unsharp=${alias}`), output);
    if (options === "alpha_amount=1") previous = output;
  }
  for (const amount of ["alpha_amount=0", "aa=0"]) {
    assert.deepEqual(await run(input, "yuva420p", "16x16", `unsharp=${amount}`), baseline);
  }
});

test("unsharp accepts alpha options on four constant YUVA444P frames", async () => {
  const input = Buffer.concat([40, 80, 120, 160].flatMap(alpha =>
    [100, 90, 140, alpha].map(value => Buffer.alloc(32 * 32, value))));
  for (const options of ["ax=3", "ay=3", "aa=0.5", "alpha_msize_x=3", "alpha_msize_y=3", "alpha_amount=0.5"]) {
    assert.deepEqual(await run(input, "yuva444p", "32x32", `unsharp=${options}`), input);
  }
});
