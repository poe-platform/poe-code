import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Zero coefficients and uniform fields isolate plane selection from trained prediction accuracy.
const width = 64, height = 32, frameSize = width * height;
const weights = Buffer.alloc(13_574_928);

async function run(planes: number, field = "t", format = "gray") {
  const planeCount = format === "gray" ? 1 : 3;
  const input = Buffer.alloc(frameSize * 3 * planeCount);
  for (let t = 0; t < 3; t++) {
    for (let plane = 0; plane < planeCount; plane++) {
      for (let y = 0; y < height; y++) {
        const start = (t * planeCount + plane) * frameSize + y * width;
        input.fill(y % 2 ? 196 - 10 * t - 20 * plane : 40 + 10 * t + 20 * plane, start, start + width);
      }
    }
  }
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/weights.bin", weights);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
        "-video_size", "64x32", "-framerate", "4", "-i", "/in", "-vf",
        `nnedi=weights=/weights.bin:pscrn=none:nns=n16:nsize=s8x4:field=${field}:planes=${planes}`,
        "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(reserved, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return { input, output: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally { await fs.destroy(); }
}

it("bypasses plane zero and reconstructs exactly the selected gray rows", async () => {
  const bypass = await run(0), filtered = await run(1);
  assert.deepEqual(bypass.output, bypass.input);
  const expected = Buffer.concat([40, 50, 60].map(value => Buffer.alloc(frameSize, value)));
  assert.deepEqual(filtered.output, expected);
  assert.equal(filtered.output.length, 6144);
  assert.equal(filtered.output.reduce((count, value, index) => count + Number(value !== bypass.output[index]), 0), 3072);
});

it("selects planes independently of bottom-field selection", async () => {
  const { input, output } = await run(2, "b", "yuv444p");
  const expected = Buffer.from(input);
  for (let t = 0; t < 3; t++) expected.fill(176 - 10 * t, (t * 3 + 1) * frameSize, (t * 3 + 2) * frameSize);
  assert.deepEqual(output, expected);
});
