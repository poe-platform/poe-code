import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = Buffer.alloc(16000);
const noise = Buffer.alloc(input.length);
let seed = 42;
for (let i = 0; i < 8000; i++) {
  input.writeInt16LE(((i * 73 % 97) - 48) * 20 + (i % 40 < 20 ? 3200 : -3200), i * 2);
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  noise.writeInt16LE((seed >>> 20) - 2048, i * 2);
}

async function run(options: string, bytes = input) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", bytes);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-af", `afftdn=nf=-35${options}`, "-f", "s16le", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), bytes);
    if (result.exitCode === 0) {
      assert.equal(stderr, "");
      assert.equal(output.length, bytes.length);
    }
    return { result, stderr, output };
  } finally { await fs.destroy(); }
}

test("bundled afftdn floor_offset and fo preserve fixed-floor output", async () => {
  const control = await run("");
  assert.equal(control.result.exitCode, 0, control.stderr);
  // Independent @ffmpeg/core 0.12.10 recordings preserve the control PCM
  // with either alias when noise tracking is disabled.
  const samples = [2699, -2284, 2253, -3029, 3196, -2193, 2261, -2809,
    3385, -3578, 2660, -2437, 3392, -3335, 2909, -2106];
  for (const [i, expected] of samples.entries()) {
    const actual = control.output.readInt16LE((400 + 500 * i) * 2);
    assert.ok(Math.abs(actual - expected) <= 1, `sample ${400 + 500 * i}: ${actual} != ${expected}`);
  }
  for (const option of ["floor_offset", "fo"]) {
    const actual = await run(`:${option}=0.6`);
    assert.equal(actual.result.exitCode, 0, actual.stderr);
    assert.deepEqual(actual.output, control.output);
  }
});

test("bundled afftdn scales tracked noise with either floor-offset name", async () => {
  const fixed = await run("", noise);
  const tracked = await run(":track_noise=1:floor_offset=0", noise);
  assert.equal(fixed.result.exitCode, 0, fixed.stderr);
  assert.equal(tracked.result.exitCode, 0, tracked.stderr);
  assert.notDeepEqual(tracked.output, fixed.output);
  let previous = tracked.output;
  for (const value of [-2, 0.6, 2]) {
    const actual = await run(`:track_noise=1:floor_offset=${value}`, noise);
    const alias = await run(`:tn=1:fo=${value}`, noise);
    assert.equal(actual.result.exitCode, 0, actual.stderr);
    assert.equal(alias.result.exitCode, 0, alias.stderr);
    assert.deepEqual(alias.output, actual.output);
    assert.notDeepEqual(actual.output, tracked.output);
    assert.notDeepEqual(actual.output, previous);
    previous = actual.output;
  }
});

test("bundled afftdn rejects floor offsets outside the inclusive -2 to 2 range", async () => {
  for (const option of ["floor_offset", "fo"]) {
    for (const value of [-2.01, 2.01]) {
      const { result, stderr, output } = await run(`:${option}=${value}`);
      assert.notEqual(result.exitCode, 0, stderr);
      assert.ok(stderr.includes("out of range [-2 - 2]"), stderr);
      assert.equal(output.toString(), "KEEP");
    }
  }
});
