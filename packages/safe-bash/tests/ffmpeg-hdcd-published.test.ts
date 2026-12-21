import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function run(input: Buffer, filter: string, graph = false) {
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  let peakReserved = 0;
  let checks = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "44100", "-ac", "2", "-i", "/in",
        ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
        "-f", "s32le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peakReserved = Math.max(peakReserved, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.ok(checks > 1);
    assert.ok(peakReserved > 0);
    assert.equal(reserved, 0);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally { await fs.destroy(); }
}

// No HDCD control packets: each PCM16 integer becomes PCM32 integer * 32768,
// retaining 6 dB of headroom. These controls do not validate encoded material.
for (const length of [65, 257, 1025]) {
  test(`bundled hdcd preserves no-code headroom across ${length} stereo samples`, async () => {
    const input = Buffer.alloc(length * 4);
    const expected = Buffer.alloc(length * 8);
    for (let i = 0; i < length; i++) {
      const left = (i % 7 - 3) * 256, right = (i % 11 - 5) * 128;
      input.writeInt16LE(left, i * 4);
      input.writeInt16LE(right, i * 4 + 2);
      expected.writeInt32LE(left * 32768, i * 8);
      expected.writeInt32LE(right * 32768, i * 8 + 4);
    }
    assert.deepEqual(await run(input, "asetnsamples=n=32:p=0,hdcd"), expected);
  });
}

test("bundled hdcd expands signed peaks in a named complex graph", async () => {
  // FFmpeg's peak expansion curve at/below its threshold and near full scale.
  // force_pe exercises expansion without claiming control-packet coverage.
  const samples = [0, 1, 22912, 22913, 24576, 30000, 32767];
  const expanded = [0, 32768, 750780416, 750813952, 808255488, 1104133888, 2146664448];
  const input = Buffer.alloc(samples.length * 4);
  const expected = Buffer.alloc(samples.length * 8);
  for (const [i, sample] of samples.entries()) {
    input.writeInt16LE(sample, i * 4);
    input.writeInt16LE(-sample, i * 4 + 2);
    expected.writeInt32LE(expanded[i]!, i * 8);
    expected.writeInt32LE(-expanded[i]!, i * 8 + 4);
  }
  assert.deepEqual(await run(input, "asetnsamples=n=3:p=0,hdcd@decode=force_pe=1", true), expected);
});
