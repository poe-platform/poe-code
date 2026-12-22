import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const inputs = [
  [32767, 32767, -32768, 20000, -20000, 1, -1, 5000],
  [32767, 0, 0, 32767, 32767, 32767, -32768, -32768, 20000, 20000,
    -20000, -20000, 1, 1, -1, -1, 5000, -6234]
];

// Complete FFmpeg 7.0.2 PCM16 recordings: gain is applied to normalized
// coefficients before fixed-point mixing, rounding and clipping.
for (const [channels, layout, options, expected] of [
  [1, "stereo", "rematrix_volume=0.5", [11585, 11585, 11585, 11585, -11585, -11585, 7071, 7071, -7071, -7071, 0, 0, 0, 0, 1768, 1768]],
  [1, "stereo", "rematrix_volume=2", [32767, 32767, 32767, 32767, -32768, -32768, 28284, 28284, -28284, -28284, 1, 1, -1, -1, 7071, 7071]],
  [1, "stereo", "rematrix_maxval=2:rematrix_volume=0.5", [11585, 11585, 11585, 11585, -11585, -11585, 7071, 7071, -7071, -7071, 0, 0, 0, 0, 1768, 1768]],
  [2, "mono", "rematrix_volume=0.5", [8192, 8192, 16384, -16384, 10000, -10000, 1, 0, -308]],
  [2, "mono", "rematrix_maxval=2:rematrix_volume=0.5", [11585, 11585, 23169, -23170, 14142, -14142, 1, -1, -436]],
  [2, "stereo", "rematrix_volume=0.5", [16384, 0, 0, 16384, 16384, 16384, -16384, -16384, 10000, 10000, -10000, -10000, 1, 1, 0, 0, 2500, -3117]],
  [2, "stereo", "rematrix_maxval=2:rematrix_volume=0.5", [16384, 0, 0, 16384, 16384, 16384, -16384, -16384, 10000, 10000, -10000, -10000, 1, 1, 0, 0, 2500, -3117]]
] as const) {
  test(`bundled aresample mixes ${channels} channels to ${layout} with ${options}`, async t => {
    const samples = inputs[channels - 1]!;
    const input = Buffer.alloc(samples.length * 2);
    samples.forEach((sample, i) => input.writeInt16LE(sample, i * 2));
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", String(channels),
        "-i", "/in", "-af", `aresample=ochl=${layout}:${options}`, "-f", "s16le", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, expected.length * 2);
    assert.deepEqual(Array.from({ length: expected.length }, (_, i) => output.readInt16LE(i * 2)), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
