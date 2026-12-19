import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function render(input: Buffer, options: string, channels = 1) {
  const fs = createMemoryFuseFileSystem();
  let reserved = 0, checks = 0, admissions = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    let diagnostic = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", String(channels),
        "-i", "/in", "-af", `afftdn=nf=-35${options}`, "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        assert.ok(bytes > 0);
        admissions++;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, `${options}: ${diagnostic}`);
    assert.equal(diagnostic, "");
    assert.ok(checks > 1);
    assert.ok(admissions > 0);
    assert.equal(reserved, 0);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length);
    return output;
  } finally { await fs.destroy(); }
}

test("bundled afftdn accepts both average-link names on mono without changing the control", async () => {
  const input = Buffer.alloc(16000);
  for (let i = 0; i < 8000; i++) {
    input.writeInt16LE(((i * 73 % 97) - 48) * 20 + (i % 40 < 20 ? 3200 : -3200), i * 2);
  }
  const control = await render(input, "");
  for (const option of ["noise_link", "nl"]) {
    assert.deepEqual(await render(input, `:${option}=average`), control);
  }
  // Independent @ffmpeg/core 0.12.10 recording, at sample 400 + 500*i.
  const expected = [2699, -2284, 2253, -3029, 3196, -2193, 2261, -2809,
    3385, -3578, 2660, -2437, 3392, -3335, 2909, -2106];
  for (const [i, sample] of expected.entries()) {
    assert.ok(Math.abs(control.readInt16LE((400 + 500 * i) * 2) - sample) <= 1);
  }
});

test("bundled afftdn averages tracked floors across unequal stereo noise levels", async () => {
  const input = Buffer.alloc(64000);
  let seed = 1;
  for (let i = 0; i < 16000; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const noise = seed / 2 ** 32 * 2 - 1;
    input.writeInt16LE(Math.round(noise * (i < 8000 ? 100 : 5000)), i * 4);
    input.writeInt16LE(Math.round(noise * 100), i * 4 + 2);
  }
  const average = await render(input, ":track_noise=1:noise_link=average", 2);
  assert.deepEqual(await render(input, ":tn=1:nl=average", 2), average);
  for (const link of ["none", "min", "max"]) {
    assert.notDeepEqual(await render(input, `:tn=1:nl=${link}`, 2), average, link);
  }
  // Independent @ffmpeg/core 0.12.10 recording, stereo pairs at 8400 + 500*i.
  // One PCM16 unit accommodates rounding differences between upstream FFTs.
  const expected = [[-626, 2], [1723, 15], [4255, 24], [1965, 12],
    [1390, 4], [493, 1], [3665, 20], [-485, -3], [1599, 10], [4740, 24],
    [2109, 10], [706, 2], [-4593, -24], [4239, 22], [19, -3], [-3963, -20]];
  for (const [i, pair] of expected.entries()) for (const [channel, sample] of pair.entries()) {
    const actual = average.readInt16LE((8400 + 500 * i) * 4 + channel * 2);
    assert.ok(Math.abs(actual - sample) <= 1, `sample ${8400 + 500 * i}, channel ${channel}: ${actual} != ${sample}`);
  }
});

test("average-linked afftdn streams output and releases memory when its CPU budget stops it", async () => {
  const fs = createMemoryFuseFileSystem();
  const reason = new Error("stop denoising");
  let written = 0, reserved = 0, checks = 0;
  try {
    const execution = createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=stereo",
        "-af", "afftdn=tn=1:nl=average", "-f", "s16le", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { assert.ok(reserved > 0); written += bytes.length; } },
      stderr: { async write() {} },
      checkBudget() { checks++; if (written > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    await assert.rejects(Promise.resolve(execution), error => error === reason);
    assert.ok(written > 0);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  } finally { await fs.destroy(); }
});
