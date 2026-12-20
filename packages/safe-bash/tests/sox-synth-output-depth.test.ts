import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

// Recorded from two SoX 14.4.2 builds with -D, signed little-endian PCM,
// and 8000 Hz input. Each cycle repeats exactly through all 800 output frames.
const recordings = [
  { frequency: 500, bits: 16, cycle: [
    0, 12540, 23170, 30273, 32767, 30273, 23170, 12540,
    0, -12540, -23170, -30273, -32767, -30273, -23170, -12540
  ] },
  { frequency: 500, bits: 24, cycle: [
    0, 3210181, 5931641, 7750063, 8388607, 7750063, 5931641, 3210181,
    0, -3210181, -5931641, -7750063, -8388607, -7750063, -5931641, -3210181
  ] },
  { frequency: 500, bits: 32, cycle: [
    0, 821806413, 1518500249, 1984016188, 2147483647, 1984016188, 1518500249, 821806413,
    0, -821806413, -1518500249, -1984016188, -2147483647, -1984016188, -1518500249, -821806413
  ] },
  { frequency: 1000, bits: 16, cycle: [0, 23170, 32767, 23170, 0, -23170, -32767, -23170] },
  { frequency: 1000, bits: 24, cycle: [0, 5931641, 8388607, 5931641, 0, -5931641, -8388607, -5931641] },
  { frequency: 1000, bits: 32, cycle: [0, 1518500249, 2147483647, 1518500249, 0, -1518500249, -2147483647, -1518500249] }
];

for (const { frequency, bits, cycle } of recordings) {
  test(`bundled SoX synthesizes full-scale ${frequency} Hz at PCM${bits} output depth`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(1000).fill(0.25)] });
    try {
      await writeFuseFile(fs, "/in.wav", input);
      const errors: Uint8Array[] = [];
      const result = await createSoxCommand().execute({
        command: "sox",
        args: ["-D", "/in.wav", "-b", String(bits), "/out.wav", "synth", "0.1", "sine", String(frequency)],
        cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.equal(Buffer.concat(errors).toString(), "");
      const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
      assert.equal(pcm.sampleRate, 8000);
      assert.equal(pcm.channels.length, 1);
      assert.deepEqual(
        Array.from(pcm.channels[0]!, sample => sample * 2 ** (bits - 1)),
        Array.from({ length: 800 }, (_, frame) => cycle[frame % cycle.length])
      );
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await fs.destroy();
    }
  });
}
