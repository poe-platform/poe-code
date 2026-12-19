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

test("bundled afftdn accepts both residual floor names without changing untracked output", async () => {
  const control = await run("");
  assert.equal(control.result.exitCode, 0, control.stderr);
  // Independent @ffmpeg/core 0.12.10 recordings: sample 400 + 500*i.
  // All three graphs preserve these samples; FFTs may round one PCM unit apart.
  const samples = [2699, -2284, 2253, -3029, 3196, -2193, 2261, -2809,
    3385, -3578, 2660, -2437, 3392, -3335, 2909, -2106];
  for (const [i, expected] of samples.entries()) {
    const actual = control.output.readInt16LE((400 + 500 * i) * 2);
    assert.ok(Math.abs(actual - expected) <= 1, `sample ${400 + 500 * i}: ${actual} != ${expected}`);
  }
  for (const option of ["residual_floor", "rf"]) {
    const actual = await run(`:${option}=-45`);
    assert.equal(actual.result.exitCode, 0, actual.stderr);
    assert.deepEqual(actual.output, control.output);
  }
});

test("bundled afftdn applies the residual floor when residual tracking is enabled", async () => {
  const untracked = await run(":rf=-45");
  assert.equal(untracked.result.exitCode, 0, untracked.stderr);
  const tracked = await run(":residual_floor=-45:track_residual=1");
  assert.equal(tracked.result.exitCode, 0, tracked.stderr);
  assert.notDeepEqual(tracked.output, untracked.output);
  const alias = await run(":rf=-45:tr=1");
  assert.equal(alias.result.exitCode, 0, alias.stderr);
  assert.deepEqual(alias.output, tracked.output);
  const higher = await run(":rf=-20:tr=1");
  assert.equal(higher.result.exitCode, 0, higher.stderr);
  assert.notDeepEqual(higher.output, tracked.output);
});

test("bundled afftdn validates the inclusive residual floor range for both names", async () => {
  for (const option of ["residual_floor", "rf"]) {
    for (const value of [-80, -20]) {
      const { result, stderr } = await run(`:${option}=${value}`);
      assert.equal(result.exitCode, 0, stderr);
    }
    for (const value of [-81, -19]) {
      const { result, stderr, output } = await run(`:${option}=${value}`);
      assert.notEqual(result.exitCode, 0, stderr);
      assert.ok(stderr.includes("out of range [-80 - -20]"), stderr);
      assert.equal(output.toString(), "KEEP");
    }
  }
});
