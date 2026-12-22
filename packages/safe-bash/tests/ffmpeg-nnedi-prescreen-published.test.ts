import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recorded from "./fixtures/ffmpeg-nnedi-prescreen.json" with { type: "json" };

// FFmpeg 7.0.2 recordings. Zero kernels isolate the predictor and prescreener biases.
const input = Buffer.from(Array.from({ length: 64 * 32 }, (_, i) =>
  30 + (7 * (i % 64) + 11 * Math.floor(i / 64)) % 190));

test("bundled nnedi uses new prescreener decisions to select cubic interpolation", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  const weights = Buffer.alloc(13_574_928);
  // Float indices in the little-endian layout: new prescreener's final biases,
  // then the n16/s8x4 predictor's Q1 and Q2 Elliott biases.
  for (const [offset, count, bias] of [[528, 4, 1], [42324, 16, 0.03], [43380, 16, -0.03]] as const) {
    for (let neuron = 0; neuron < count; neuron++) weights.writeFloatLE(bias, 4 * (offset + neuron));
  }
  await writeFuseFile(fs, "/weights.bin", weights);
  const outputs: Buffer[] = [];
  for (const pscrn of ["none", "new"] as const) {
    let stderr = "", reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", "64x32", "-framerate", "1", "-i", "/in", "-vf",
        `nnedi=weights=/weights.bin:field=t:pscrn=${pscrn}:nns=n16:nsize=s8x4`,
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", `/${pscrn}`],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(reserved, 0);
    const output = Buffer.from(await readFuseFile(fs, `/${pscrn}`));
    assert.deepEqual(output, inflateSync(Buffer.from(recorded[pscrn], "base64")));
    for (let y = 0; y < 32; y += 2) {
      assert.deepEqual(output.subarray(y * 64, (y + 1) * 64), input.subarray(y * 64, (y + 1) * 64));
    }
    outputs.push(output);
  }
  assert.equal(outputs[0]!.reduce((count, value, i) => count + Number(value !== outputs[1]![i]), 0), 1019);
  for (let y = 3; y < 29; y += 2) {
    for (let x = 0; x < 64; x++) {
      const cubic = (-3 * input[(y - 3) * 64 + x]! + 19 * input[(y - 1) * 64 + x]!
        + 19 * input[(y + 1) * 64 + x]! - 3 * input[(y + 3) * 64 + x]!) / 32;
      assert.equal(outputs[1]![y * 64 + x], Math.max(0, Math.min(255, Math.trunc(cubic))));
    }
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
});
