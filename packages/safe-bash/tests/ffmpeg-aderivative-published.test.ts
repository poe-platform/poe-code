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

// Exact dyadic arithmetic, independently confirmed with FFmpeg 7.0.2.
for (const length of [65, 257, 1025]) {
  it(`bundled aderivative keeps both channel histories across 32-sample frames (${length} samples)`, async () => {
    const samples = Array.from({ length }, (_, i) => [(i % 7 - 3) / 128, (i % 11 - 5) / 256]).flat();
    const expected = samples.map((sample, i) => sample - (i < 2 ? 0 : samples[i - 2]!));
    const output = await run(samples, "asetnsamples=n=32:p=0,aderivative,ashowinfo");
    assert.deepEqual(output.samples, expected);
    assert.ok(output.stderr.includes("fmt:dblp channels:2"), output.stderr);
    assert.ok(output.stderr.includes("rate:8000"), output.stderr);
  });
}

for (const format of ["fltp", "dblp"]) {
  it(`bundled aderivative retains negotiated ${format} arithmetic`, async () => {
    const samples = [0.123456789123, -0.987654321987, -0.765432198765, 0.111111111111, 0.000000001, -0.222222222222];
    const input = format === "fltp" ? samples.map(Math.fround) : samples;
    const expected = input.map((sample, i) => {
      const difference = sample - (i < 2 ? 0 : input[i - 2]!);
      return format === "fltp" ? Math.fround(difference) : difference;
    });
    const output = await run(samples, `aformat=sample_fmts=${format},asetnsamples=n=1:p=0,aderivative`);
    assert.deepEqual(output.samples, expected);
  });
}

it("bundled aderivative supports complex graphs and named instances", async () => {
  assert.deepEqual((await run([0.5, -0.25, 0.75, 0.5], "aderivative@delta", true)).samples,
    [0.5, -0.25, 0.25, 0.75]);
});

it("bundled aderivative resets channel history while disabled", async () => {
  assert.deepEqual((await run([0.5, -0.25, 0.75, 0.5, 0.25, 0.125],
    "asetnsamples=n=1:p=0,aderivative=enable='not(eq(n,1))'")).samples,
  [0.5, -0.25, 0.75, 0.5, 0.25, 0.125]);
});
