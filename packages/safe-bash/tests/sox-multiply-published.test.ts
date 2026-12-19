import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

async function run(inputs: number[][][], bits: 16 | 32, args: string[]) {
  const fs = createMemoryFuseFileSystem();
  const errors: Uint8Array[] = [];
  const files = inputs.map(channels => encodeWav({
    sampleRate: 8000,
    channels: channels.map(samples => Float64Array.from(samples, sample => sample / 2 ** (bits - 1)))
  }, { bitsPerSample: bits }));
  try {
    for (const [index, bytes] of files.entries()) await writeFuseFile(fs, `/in${index}.wav`, bytes);
    const result = await createSoxCommand().execute({
      command: "sox", args: [...args, "-b", "32", "-e", "signed-integer", "/out.wav"],
      cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    const stderr = Buffer.concat(errors).toString();
    assert.equal(result.exitCode, 0, stderr);
    for (const [index, bytes] of files.entries()) assert.deepEqual(await readFuseFile(fs, `/in${index}.wav`), bytes);
    const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
    assert.equal(pcm.sampleRate, 8000);
    return { stderr, channels: pcm.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)) };
  } finally {
    await fs.destroy();
  }
}

// SoX 14.4.2 sox.c:combiner_drain multiplies in input order and uses
// SOX_ROUND_CLIP_COUNT after each product. PCM32 output avoids automatic dither.
test("bundled SoX rounds signed half samples after each multiplication", async () => {
  const inputs = [[[1, -1, 3, -3]], [[1073741824, 1073741824, 1073741824, 1073741824]],
    [[1073741824, 1073741824, 1073741824, 1073741824]]];
  assert.deepEqual(await run(inputs, 32, ["-T", "/in0.wav", "/in1.wav", "/in2.wav"]), {
    channels: [[1, -1, 1, -1]], stderr: ""
  });
  assert.deepEqual(await run(inputs, 32, ["--combine=multiply", "/in1.wav", "/in2.wav", "/in0.wav"]), {
    channels: [[0, 0, 1, -1]], stderr: ""
  });
});

test("bundled SoX multiplies mono, stereo, and mixed channels through the longest input", async () => {
  const a = [-8192, 4096, 8192, -4096, -8192, 4096, 8192, -4096];
  const b = [4096, -8192, 0, 8192, 4096, -8192, 0, 8192];
  for (const layout of ["mono", "stereo", "mixed"]) {
    for (const length of [8, 5]) {
      const first = layout === "mono" ? [a] : [a, a.map(sample => sample / 2)];
      const second = layout === "stereo" ? [b.slice(0, length), b.slice(0, length).map(sample => sample / 2)] : [b.slice(0, length)];
      const expected = [-67108864, -67108864, 0, -67108864, -67108864, 0, 0, 0];
      if (length === 8) { expected[5] = -67108864; expected[7] = -67108864; }
      const result = await run([first, second], 16,
        [...(length === 8 ? ["-T"] : ["--combine", "multiply"]), "/in0.wav", "/in1.wav"]);
      assert.deepEqual(result.channels, layout === "mono" ? [expected] : [expected,
        layout === "mixed" ? Array(8).fill(0) : expected.map(sample => sample / 4)]);
      if (layout === "mixed") assert.ok(result.stderr.includes("Input files don't have the same # channels"), result.stderr);
      else assert.equal(result.stderr, "");
      if (layout !== "mixed") {
        const concat = await run([first, second], 16, ["/in0.wav", "/in1.wav"]);
        assert.deepEqual(concat.channels, first.map((samples, channel) =>
          [...samples, ...second[channel]!].map(sample => sample * 65536)));
        assert.equal(concat.stderr, "");
      }
    }
  }
});

test("bundled SoX applies input gain before multiplying and zeroes a missing first-input tail", async () => {
  assert.deepEqual(await run([[[1, -1]], [[1073741824, 1073741824, 1073741824]]], 32,
    ["-T", "-v", ".5", "/in0.wav", "/in1.wav"]), {
    channels: [[1, -1, 0]], stderr: ""
  });
});

test("bundled SoX clips a product before multiplying the next input", async () => {
  const result = await run([[[-2147483648]], [[-2147483648]], [[-2147483648]]], 32,
    ["-T", "/in0.wav", "/in1.wav", "/in2.wav"]);
  assert.deepEqual(result.channels, [[-2147483647]]);
  assert.ok(result.stderr.includes("mix-combining clipped 1 samples"), result.stderr);
});
