import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function run(options: string) {
  const input = Buffer.alloc(16000);
  for (let i = 0; i < 8000; i++) {
    input.writeInt16LE(((i * 73 % 97) - 48) * 20 + (i % 40 < 20 ? 3200 : -3200), i * 2);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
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
  } finally { await fs.destroy(); }
}

test("bundled afftdn applies the Bark band multiplier through both option names", async () => {
  const control = await run("");
  assert.equal(control.result.exitCode, 0, control.stderr);
  const multiplied = await run(":band_multiplier=2");
  assert.equal(multiplied.result.exitCode, 0, multiplied.stderr);
  assert.notDeepEqual(multiplied.output, control.output);
  // Independent @ffmpeg/core 0.12.10 recordings: sample 400 + 500*i.
  // FFT implementations may round one PCM unit apart.
  const samples = [2687, -2308, 2236, -3019, 3217, -2185, 2258, -2818,
    3368, -3582, 2680, -2410, 3406, -3347, 2887, -2121];
  for (const [i, expected] of samples.entries()) {
    const actual = multiplied.output.readInt16LE((400 + 500 * i) * 2);
    assert.ok(Math.abs(actual - expected) <= 1, `sample ${400 + 500 * i}: ${actual} != ${expected}`);
  }
  const alias = await run(":bm=2");
  assert.equal(alias.result.exitCode, 0, alias.stderr);
  assert.deepEqual(alias.output, multiplied.output);
});

test("bundled afftdn retains the default Bark band multiplier", async () => {
  const control = await run("");
  assert.equal(control.result.exitCode, 0, control.stderr);
  for (const option of ["band_multiplier", "bm"]) {
    const actual = await run(`:${option}=1.25`);
    assert.equal(actual.result.exitCode, 0, actual.stderr);
    assert.deepEqual(actual.output, control.output);
  }
});

test("bundled afftdn validates the inclusive 0.2 to 5 band multiplier range", async () => {
  for (const option of ["band_multiplier", "bm"]) {
    for (const value of [0.2, 5]) {
      const { result, stderr } = await run(`:${option}=${value}`);
      assert.equal(result.exitCode, 0, stderr);
    }
    for (const value of [0.19, 5.01]) {
      const { result, stderr, output } = await run(`:${option}=${value}`);
      assert.notEqual(result.exitCode, 0, stderr);
      assert.ok(stderr.includes("out of range [0.2 - 5]"), stderr);
      assert.equal(output.toString(), "KEEP");
    }
  }
});
