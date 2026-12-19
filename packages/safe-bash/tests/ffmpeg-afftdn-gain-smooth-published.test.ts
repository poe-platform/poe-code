import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function run(options: string, rate = 8000) {
  const input = Buffer.alloc(rate * 2);
  for (let i = 0; i < rate; i++) {
    input.writeInt16LE(((i * 73 % 97) - 48) * 20 + (i % 40 < 20 ? 3200 : -3200), i * 2);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", String(rate), "-ac", "1", "-i", "/in",
        "-af", `afftdn=nf=-35${options}`, "-f", "s16le", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    if (result.exitCode === 0) {
      assert.equal(stderr, "");
      assert.equal(output.length, input.length);
    }
    return { result, stderr, output };
  } finally {
    await fs.destroy();
  }
}

test("bundled afftdn smooths neighboring gains with either alias and disables smoothing at zero", async () => {
  const control = await run("");
  assert.equal(control.result.exitCode, 0, control.stderr);
  const smoothed = await run(":gain_smooth=4");
  assert.equal(smoothed.result.exitCode, 0, smoothed.stderr);
  assert.notDeepEqual(smoothed.output, control.output);
  const alias = await run(":gs=4");
  assert.equal(alias.result.exitCode, 0, alias.stderr);
  assert.deepEqual(alias.output, smoothed.output);

  // Recorded @ffmpeg/core 0.12.10 PCM16, every 250th sample at 8000 Hz.
  // Allow one PCM unit for FFT rounding differences between target versions.
  const reference = [0, 3316, -1850, -2794, 1739, 2882, -2422, -3290,
    2404, 3671, -1742, -3788, 1845, 3120, -2317, -3089,
    2655, 3731, -2702, -3608, 2073, 3214, -1975, -2823,
    2783, 2794, -2539, -3426, 2167, 3548, -1777, -2723];
  for (const [i, expected] of reference.entries()) {
    const actual = smoothed.output.readInt16LE(i * 500);
    assert.ok(Math.abs(actual - expected) <= 1, `sample ${i * 250}: ${actual} != ${expected}`);
  }
  for (const option of ["gain_smooth", "gs"]) {
    const disabled = await run(`:${option}=0`);
    assert.equal(disabled.result.exitCode, 0, disabled.stderr);
    assert.deepEqual(disabled.output, control.output);
  }
});

test("bundled afftdn supports radius 50 and retains gains where the full smoothing window cannot fit", async () => {
  for (const rate of [8000, 800]) {
    const control = await run("", rate);
    const maximum = await run(":gain_smooth=50", rate);
    const alias = await run(":gs=50", rate);
    for (const actual of [control, maximum, alias]) assert.equal(actual.result.exitCode, 0, actual.stderr);
    assert.deepEqual(alias.output, maximum.output);
    if (rate === 8000) assert.notDeepEqual(maximum.output, control.output);
    // At 800 Hz there are only 17 bins, so every bin lies within the edge region.
    else assert.deepEqual(maximum.output, control.output);
  }
});

test("bundled afftdn rejects smoothing radii outside 0 through 50 without replacing output", async () => {
  for (const option of ["gain_smooth", "gs"]) {
    for (const value of [-1, 51]) {
      const { result, stderr, output } = await run(`:${option}=${value}`);
      assert.notEqual(result.exitCode, 0, stderr);
      assert.ok(stderr.includes("out of range [0 - 50]"), stderr);
      assert.equal(output.toString(), "KEEP");
    }
  }
});
