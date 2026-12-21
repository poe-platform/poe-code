import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function run(input: Buffer, filter: string, format = "s16le", graph = false) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      args: ["-v", "error", "-y", "-f", "f64le", "-ar", "48000", "-ac", "2", "-i", "/in",
        ...(graph ? ["-filter_complex", `[0:a]${filter}[o]`, "-map", "[o]"] : ["-af", filter]),
        "-f", format, "/out"],
      command: "ffmpeg", cwd: "/", env: {}, fs, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally {
    await fs.destroy();
  }
}

// FFmpeg 7.0.2's recorded zero response, including a partial final hop.
for (const length of [65, 257, 1025]) {
  it(`bundled adrc preserves ${length} samples of stereo silence`, async () => {
    const output = await run(Buffer.alloc(length * 16), "asetnsamples=n=32:p=0,adrc");
    assert.deepEqual(output, Buffer.alloc(length * 4));
  });
}

it("bundled adrc supports named filters in complex graphs", async () => {
  const output = await run(Buffer.alloc(257 * 16), "adrc@d=transfer=p:attack=1:release=5", "s16le", true);
  assert.deepEqual(output, Buffer.alloc(257 * 4));
});

it("bundled adrc retains per-channel envelopes across small input frames", async () => {
  const length = 1025, rate = 48000, size = 256, hop = 64, delay = 192;
  const input = Buffer.alloc(length * 16);
  const samples = Float32Array.from({ length }, (_, i) => 0.2 * Math.sin(i * 0.13) + (i % 31 === 0 ? 0.1 : 0));
  for (let i = 0; i < length; i++) {
    input.writeDoubleLE(samples[i]!, i * 16);
    input.writeDoubleLE(samples[i]!, i * 16 + 8);
  }
  const filter = "adrc=transfer='if(eq(ch,0),p+12,p-12)':attack=1:release=5";
  const output = await run(input, `asetnsamples=n=32:p=0,${filter}`, "f32le");
  assert.equal(output.length, length * 8);
  assert.deepEqual(output, await run(input, filter, "f32le"));
  // A constant dB offset gives a frequency-independent gain. Compute its
  // attack/release recurrence and squared-Hann overlap sum without an FFT.
  for (const [channel, db] of [12, -12].entries()) {
    const coefficient = Math.fround(Math.exp(-1 / ((db > 0 ? 1 : 5) * rate / 1000)));
    for (let i = 0; i < length; i++) {
      let weight = 0;
      const n = Math.floor(i / hop);
      for (let m = Math.max(0, n - 3); m <= n; m++) {
        const window = 0.5 * (1 - Math.cos(2 * Math.PI * (i - m * hop) / size));
        const gain = 10 ** (db * (1 - coefficient ** (m + 1)) / 20);
        weight += window * window * gain / 1.5;
      }
      const expected = (samples[i - delay] ?? 0) * weight;
      const actual = output.readFloatLE(i * 8 + channel * 4);
      assert.ok(Number.isFinite(actual));
      assert.ok(Math.abs(actual - expected) < 2e-6, `channel=${channel}, sample=${i}`);
    }
  }
});
