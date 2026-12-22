import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 PCM16 output: isolated speakers, full scale, signed
// rounding, and mixed-sign frames. No native process is needed by these tests.
const frames = [
  [32767, 0, 0, 0, 0, 0],
  [0, 32767, 0, 0, 0, 0],
  [0, 0, 32767, 0, 0, 0],
  [0, 0, 0, 32767, 0, 0],
  [0, 0, 0, 0, 32767, 0],
  [0, 0, 0, 0, 0, 32767],
  [32767, 32767, 32767, 32767, 32767, 32767],
  [-32768, -32768, -32768, -32768, -32768, -32768],
  [20000, 20000, 20000, 20000, 20000, 20000],
  [-20000, -20000, -20000, -20000, -20000, -20000],
  [1, 1, 1, 1, 1, 1],
  [-1, -1, -1, -1, -1, -1],
  [5000, -6234, 7468, -8702, 9936, -11170],
];
const input = Buffer.alloc(frames.length * 12);
frames.flat().forEach((sample, index) => input.writeInt16LE(sample, index * 2));

const cases: [string, number[]][] = [
  ["aformat=channel_layouts=mono", [6786, 6786, 9598, 0, 4799, 4799, 32767, -32768, 20000, -20000, 1, -1, 1751]],
  ["aresample=ochl=mono", [6786, 6786, 9598, 0, 4799, 4799, 32767, -32768, 20000, -20000, 1, -1, 1751]],
  ["aresample=ochl=mono:rematrix_volume=0.5", [3393, 3393, 4799, 0, 2399, 2399, 16383, -16383, 9999, -9999, 0, 0, 876]],
  ["aresample=ochl=mono:rematrix_volume=2", [13573, 13573, 19194, 0, 9598, 9598, -1, -1, -25535, 25535, 2, -2, 3502]],
  ["aresample=ochl=mono:rematrix_volume=-1", [23169, 23169, 32767, 0, 16384, 16384, -19199, 19196, 2748, -2748, 3, -3, 5978]],
  ["aresample=ochl=mono:rematrix_maxval=0.5", [3393, 3393, 4799, 0, 2399, 2399, 16383, -16383, 9999, -9999, 0, 0, 876]],
  ["aresample=ochl=mono:rematrix_maxval=2", [13573, 13573, 19194, 0, 9598, 9598, -1, -1, -25535, 25535, 2, -2, 3502]],
  ["aresample=ochl=mono:rematrix_maxval=2:rematrix_volume=0.5", [6786, 6786, 9598, 0, 4799, 4799, 32767, -32768, 20000, -20000, 1, -1, 1751]],
  ["aresample=ochl=mono:lfe_mix_level=0.5", [5920, 5920, 8372, 4186, 4186, 4186, -32767, 32766, 20001, -20001, 1, -1, 416]],
  ["aresample=ochl=mono:lfe_mix_level=1:rematrix_volume=2", [10498, 10498, 14847, 14847, 7423, 7423, -2, 0, -25536, 25536, 2, -2, -1234]],
  ["aresample=ochl=mono:clev=0.25", [8372, 8372, 4186, 0, 5920, 5920, -32767, 32766, 20001, -20001, 1, -1, 416]],
  ["aresample=ochl=mono:slev=0.25", [8372, 8372, 11839, 0, 2093, 2093, -32768, 32767, 20001, -20001, 1, -1, 2304]],
  ["aresample=ochl=mono:center_mix_level=0:surround_mix_level=0", [16384, 16384, 0, 0, 0, 0, 32767, -32768, 20000, -20000, 1, -1, -617]],
  ["aresample=ochl=mono:clev=0.25:slev=0.5:lfe_mix_level=0.25", [8503, 8503, 4252, 3006, 4252, 4252, 32767, -32768, 20000, -20000, 1, -1, -310]],
];

async function convert(filter: string, options: string[] = []) {
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "6", "-i", "/in",
        "-af", filter, ...options, "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(reserved, 0);
    return { ...result, stderr, output: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally { await fs.destroy(); }
}

for (const [filter, expected] of cases) {
  it(`downmixes 5.1 PCM16 with ${filter}`, async () => {
    const result = await convert(filter);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Array.from({ length: result.output.length / 2 }, (_, i) => result.output.readInt16LE(i * 2)), expected);
  });
}

it("preserves 5.1 when it is an accepted aformat layout", async () => {
  const result = await convert("aformat=channel_layouts=mono|5.1");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, input);
});

it("requires automatic conversion for aformat but permits explicit aresample", async () => {
  const implicit = await convert("aformat=channel_layouts=mono", ["-noauto_conversion_filters"]);
  assert.notEqual(implicit.exitCode, 0);
  assert.ok(implicit.stderr.includes("automatic conversion is disabled"), implicit.stderr);
  assert.equal(implicit.output.toString(), "KEEP");
  const explicit = await convert("aresample=out_chlayout=mono", ["-noauto_conversion_filters"]);
  assert.equal(explicit.exitCode, 0, explicit.stderr);
  assert.deepEqual(Array.from({ length: explicit.output.length / 2 }, (_, i) => explicit.output.readInt16LE(i * 2)), cases[0]![1]);
});
