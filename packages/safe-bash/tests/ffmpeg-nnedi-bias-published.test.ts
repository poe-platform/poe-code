import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recorded from "./fixtures/ffmpeg-nnedi-bias.json" with { type: "json" };

// FFmpeg 7.0.2 recordings with zero kernels and nonzero Elliott biases.
// Only the selected n16/s8x4 predictor banks matter: Q1 is ±0.03 and Q2 is ∓0.03.
// These offsets are float indices in NNEDI's little-endian weights layout.
const input = Buffer.from(Array.from({ length: 64 * 32 }, (_, i) =>
  30 + (7 * (i % 64) + 11 * Math.floor(i / 64)) % 190));

test("bundled nnedi selects the requested error bank and averages both slow quality passes", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  for (const [path, sign] of [["/weights.bin", 1], ["/alt.bin", -1]] as const) {
    const weights = Buffer.alloc(13_574_928);
    for (const [offset, bias] of [[42324, 0.03], [43380, -0.03], [1738644, -0.03], [1739700, 0.03]] as const) {
      for (let neuron = 0; neuron < 16; neuron++) weights.writeFloatLE(sign * bias, 4 * (offset + neuron));
    }
    await writeFuseFile(fs, path, weights);
  }
  const outputs: Buffer[] = [];
  for (const [path, options, expected] of [
    ["/weights.bin", "", recorded.positive],
    ["/alt.bin", "", recorded.negative],
    ["/weights.bin", ":etype=a", recorded.positive],
    ["/weights.bin", ":etype=s", recorded.negative],
    ["/weights.bin", ":qual=fast", recorded.positive],
    ["/weights.bin", ":qual=slow", recorded.slow]
  ] as const) {
    const chunks: Buffer[] = [];
    let stderr = "", reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", "64x32", "-framerate", "1", "-i", "/in", "-vf",
        `nnedi=weights=${path}:field=t:pscrn=none:nns=n16:nsize=s8x4${options}`,
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { chunks.push(Buffer.from(bytes)); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(reserved, 0);
    const output = Buffer.concat(chunks);
    assert.deepEqual(output, inflateSync(Buffer.from(expected, "base64")));
    for (let y = 0; y < 32; y += 2) {
      assert.deepEqual(output.subarray(y * 64, (y + 1) * 64), input.subarray(y * 64, (y + 1) * 64));
    }
    outputs.push(output);
  }
  assert.equal(outputs[0]!.reduce((count, value, i) => count + Number(value !== outputs[1]![i]), 0), 1024);
  assert.deepEqual(outputs[0], outputs[2]);
  assert.deepEqual(outputs[1], outputs[3]);
  assert.deepEqual(outputs[0], outputs[4]);
  assert.equal(outputs[4]!.reduce((count, value, i) => count + Number(value !== outputs[5]![i]), 0), 1024);
  // Opposite Elliott biases cancel before byte truncation, leaving the local
  // field-window mean. Check interior pixels independently of the recording.
  for (let y = 9; y < 21; y += 2) {
    for (let x = 20; x < 44; x++) {
      let sum = 0;
      for (let dy = -3; dy <= 3; dy += 2) {
        for (let dx = -3; dx <= 4; dx++) sum += input[(y + dy) * 64 + x + dx]!;
      }
      assert.equal(outputs[5]![y * 64 + x], Math.trunc(sum / 32), `slow mean at ${x},${y}`);
    }
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
});
