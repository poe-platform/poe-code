import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-nnedi-selection.json" with { type: "json" };

// FFmpeg 7.0.2 recordings with zero kernels and distinct Elliott biases for
// each topology. This checks coefficient selection, not trained accuracy.
const width = 64, height = 32;
const input = Buffer.from(Array.from({ length: width * height }, (_, i) =>
  30 + (7 * (i % width) + 11 * Math.floor(i / width)) % 190));
const weights = Buffer.alloc(13_574_928);
for (const offset of [528, 808, 1088]) {
  for (let i = 0; i < 4; i++) weights.writeFloatLE(1, (offset + i) * 4);
}
let offset = 1092;
for (const sign of [1, -1]) {
  for (const [nnsIndex, neurons] of [16, 32, 64, 128, 256].entries()) {
    for (const [nsizeIndex, area] of [48, 96, 192, 288, 32, 64, 128].entries()) {
      const bias = sign * (0.01 + 0.01 * nnsIndex + 0.005 * nsizeIndex);
      for (const qualitySign of [1, -1]) {
        const start = offset + 2 * neurons * area + neurons;
        for (let i = 0; i < neurons; i++) weights.writeFloatLE(qualitySign * bias, (start + i) * 4);
        offset += 2 * neurons * (area + 1);
      }
    }
  }
}
assert.equal(offset * 4, weights.length);

it("selects NNEDI neighborhoods and neuron coefficient blocks independently", async () => {
  const outputs: Buffer[] = [];
  for (const row of cases) {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/weights.bin", weights);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "64x32", "-framerate", "1", "-i", "/in", "-vf",
          `nnedi=weights=/weights.bin:field=t:pscrn=none:nns=${row.nns}:nsize=${row.nsize}`,
          "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, inflateSync(Buffer.from(row.output, "base64")), `${row.nsize}/${row.nns}`);
      for (let y = 0; y < height; y += 2) {
        assert.deepEqual(output.subarray(y * width, (y + 1) * width), input.subarray(y * width, (y + 1) * width));
      }
      outputs.push(output);
    } finally {
      await fs.destroy();
      assert.equal(reserved, 0);
    }
  }
  assert.equal(outputs[1]!.reduce((count, value, i) => count + Number(value !== outputs[0]![i]), 0), 1014);
  assert.equal(outputs[2]!.reduce((count, value, i) => count + Number(value !== outputs[0]![i]), 0), 1024);
});
