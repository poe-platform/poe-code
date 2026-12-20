import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import references from "./fixtures/afftfilt-half-gain.json" with { type: "json" };

async function filter(input: Buffer, expression: string) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1",
        "-i", "/in", "-af", expression, "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally {
    await fs.destroy();
  }
}

// FFmpeg 7.0.2: 14 recordings per fixture across default, scalar, SSE2, AVX,
// AVX2 and AVX2+FMA3. Hash every invariant sample; only Hamming sample 1435
// varies across CPU profiles, so its two bytes are zeroed before hashing.
for (const reference of references.cases) {
  test(`bundled ffmpeg preserves afftfilt half gain: ${reference.frames} frames, ${reference.filter}`, async () => {
    const input = Buffer.from(references.input, "base64").subarray(0, reference.frames * 2);
    const output = await filter(input, reference.filter);
    assert.equal(output.length, input.length);
    for (const sample of reference.excludedSamples) output.writeInt16LE(0, sample * 2);
    assert.equal(createHash("sha256").update(output).digest("hex"), reference.sha256);
  });
}

test("bundled afftfilt retains silence when both spectra are zero", async () => {
  const input = Buffer.from(references.input, "base64").subarray(0, 800 * 2);
  const output = await filter(input, "afftfilt=real=0:imag=0:win_size=128:win_func=hann:overlap=0.5");
  assert.deepEqual(output, Buffer.alloc(input.length));
});

test("bundled afftfilt retains rectangular half gain without overlap", async () => {
  const input = Buffer.alloc(32 * 2), expected = Buffer.alloc(input.length);
  for (let sample = 0; sample < 32; sample++) {
    const value = (sample - 16) * 512;
    input.writeInt16LE(value, sample * 2);
    expected.writeInt16LE(value / 2, sample * 2);
  }
  const output = await filter(input, "afftfilt=real=re*0.5:imag=im*0.5:win_size=16:win_func=rect:overlap=0");
  assert.deepEqual(output, expected);
});
