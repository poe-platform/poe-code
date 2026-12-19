import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "../src/commands/ffmpeg/index.js";

function input(channels: number, length = 1025) {
  const bytes = Buffer.alloc(length * channels * 2);
  for (let i = 0; i < length; i++) for (let c = 0; c < channels; c++) {
    bytes.writeInt16LE(Math.round(7000 * Math.sin(2 * Math.PI * (220 + 110 * c) * i / 8000))
      + (i * 31 + c * 73) % 509 - 254, (i * channels + c) * 2);
  }
  return bytes;
}

async function run(filter: string, channels = 1, options: FfmpegCommandsOptions = {}, length = 1025, graph = false) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input(channels, length));
    await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
    const result = await createFfmpegCommand(options).execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", String(channels), "-i", "/in",
        ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]), "-f", "s16le", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { result, stderr, bytes: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally { await fs.destroy(); }
}

// Complete PCM16 digests recorded with FFmpeg 5.1.4 WASM. The n7.0.2
// algorithm is unchanged, including its initial delay and unflushed EOF tail.
for (const [channels, filter, sha256] of [
  [1, "anlmdn", "1e8617cb859ace2356399a3e29e3e4c0e2359b09f6a3d70a799f7b4c91398966"],
  [1, "anlmdn=p=0.001:r=0.002:s=0.00001", "bde3a2f4a5a209a0280e6fb97be1b81a84e250e72e04e84321ea9f4c45a2671f"],
  [2, "anlmdn", "53db449be670ac9382a0b5b362f82171a7af842a056edfc00e805b5521585a66"],
  [2, "anlmdn=p=0.001:r=0.002:s=0.00001", "53047a07ac33a0327720e188de4ec679e7102881f8b93aeb626a3ba925435371"]
] as const) it(`bundled ${filter} matches native ${channels}-channel PCM`, async () => {
  const { result, stderr, bytes } = await run(filter, channels);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(bytes.length, 1025 * channels * 2);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256);
});

it("bundled anlmdn negotiates planar float and accepts a named instance in an audio graph", async () => {
  const { result, stderr, bytes } = await run("aformat=sample_fmts=dblp,anlmdn@clean", 1, {}, 1025, true);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), "1e8617cb859ace2356399a3e29e3e4c0e2359b09f6a3d70a799f7b4c91398966");
});

it("bundled anlmdn denoises and separates delayed input, output and noise", async () => {
  const results = [];
  for (const mode of ["i", "o", "n"]) {
    const result = await run(`anlmdn=strength=10:patch=2ms:research=6ms:smooth=11:output=${mode}`);
    assert.equal(result.result.exitCode, 0, result.stderr);
    assert.equal(result.bytes.length, 2050);
    results.push(result.bytes);
  }
  const [original, denoised, noise] = results as [Buffer, Buffer, Buffer];
  const delayed = Buffer.alloc(2050);
  input(1).copy(delayed, 64 * 2, 0, (1025 - 64) * 2);
  assert.deepEqual(original, delayed);
  assert.notDeepEqual(denoised, original);
  assert.ok(noise.some(byte => byte !== 0));
  for (let i = 0; i < original.length; i += 2) {
    assert.ok(Math.abs(original.readInt16LE(i) - denoised.readInt16LE(i) - noise.readInt16LE(i)) <= 1);
  }
});

for (const length of [1, 32, 33, 34, 65]) it(`bundled anlmdn preserves ${length} samples at EOF`, async () => {
  const { result, stderr, bytes } = await run("anlmdn=o=i", 2, {}, length);
  assert.equal(result.exitCode, 0, stderr);
  const expected = Buffer.alloc(length * 4);
  if (length > 64) input(2, length).copy(expected, 64 * 4, 0, (length - 64) * 4);
  assert.deepEqual(bytes, expected);
});

for (const option of ["s=0", "p=0", "r=1", "m=0", "o=3", "s=bogus", "unknown=1"]) {
  it(`bundled anlmdn rejects ${option} without replacing output`, async () => {
    const { result, stderr, bytes } = await run(`anlmdn=${option}`);
    assert.notEqual(result.exitCode, 0, stderr);
    assert.ok(stderr.includes("anlmdn"), stderr);
    assert.equal(bytes.toString(), "KEEP");
  });
}

it("bundled anlmdn preserves output when input exceeds its resource limit", async () => {
  const { result, bytes } = await run("anlmdn", 1, { limits: { maxInputBytes: 1 } });
  assert.notEqual(result.exitCode, 0);
  assert.equal(bytes.toString(), "KEEP");
});

it("bundled anlmdn cancels during output and retains the caller's reason", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("stop denoising");
  try {
    const result = createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: controller.signal,
      args: ["-v", "error", "-f", "lavfi", "-i", "sine=r=8000:d=1", "-af", "anlmdn", "-f", "s16le", "pipe:1"],
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { assert.ok(bytes.length > 0); controller.abort(reason); } },
      stderr: { async write() {} }
    });
    await assert.rejects(Promise.resolve(result), error => error === reason);
  } finally { await fs.destroy(); }
});
