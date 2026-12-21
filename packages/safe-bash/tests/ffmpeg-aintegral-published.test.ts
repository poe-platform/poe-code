import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function run(samples: number[], filter: string, graph = false) {
  const input = Buffer.alloc(samples.length * 8);
  samples.forEach((sample, i) => input.writeDoubleLE(sample, i * 8));
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      args: ["-v", "info", "-y", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
        ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
        "-f", "f64le", "/out"],
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return { samples: Array.from({ length: samples.length }, (_, i) => output.readDoubleLE(i * 8)), stderr };
  } finally {
    await fs.destroy();
  }
}

// Exact dyadic sums, independently confirmed against FFmpeg 7.0.2.
for (const length of [65, 257, 1025]) {
  it(`bundled aintegral integrates both channels across 32-sample frames (${length} samples)`, async () => {
    const samples = Array.from({ length }, (_, i) => [(i % 7 - 3) / 128, (i % 11 - 5) / 256]).flat();
    const expected = samples.map((_, i) => samples.slice(i % 2, i + 1)
      .reduce((sum, value, j) => sum + (j % 2 === 0 ? value : 0), 0));
    const output = await run(samples, "asetnsamples=n=32:p=0,aintegral,ashowinfo");
    assert.deepEqual(output.samples, expected);
    assert.ok(output.stderr.includes("fmt:dblp channels:2"), output.stderr);
    assert.ok(output.stderr.includes("rate:8000"), output.stderr);
  });
}

for (const format of ["fltp", "dblp"]) {
  it(`bundled aintegral retains ${format} precision in the accumulated state`, async () => {
    // The small increment is lost in float history, but survives in double history.
    const samples = [1, -1, 2 ** -25, -(2 ** -25), -1, 1, 0.125, -0.25];
    const output = await run(samples, `aformat=sample_fmts=${format},asetnsamples=n=1:p=0,aintegral`);
    const epsilon = format === "fltp" ? 0 : 2 ** -25;
    assert.deepEqual(output.samples, [1, -1, 1 + epsilon, -1 - epsilon, epsilon, 0 - epsilon, 0.125 + epsilon, -0.25 - epsilon]);
  });
}

it("supports complex graphs and independent named instances", async () => {
  assert.deepEqual((await run([0.5, -0.25, 0.75, 0.5, -0.25, 0.125],
    "aintegral@first,aintegral@second", true)).samples,
  [0.5, -0.25, 1.75, 0, 2.75, 0.375]);
});

it("resets each channel history on disabled frames", async () => {
  assert.deepEqual((await run([0.5, -0.25, 0.75, 0.5, 0.25, 0.125, 0.5, -0.25],
    "asetnsamples=n=1:p=0,aintegral=enable='not(eq(n,1))'")).samples,
  [0.5, -0.25, 0.75, 0.5, 0.25, 0.125, 0.75, -0.125]);
});
