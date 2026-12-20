import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

// SoX 14.4.2 synth.c treats a zero sample count as no internal stop.
// Phase (2*i+1)/16 avoids square-wave discontinuities; odd PCM32 inputs
// keep the mix averages integral, so every expected sample is exact.
const wave = [1, 1, 1, 1, -1, -1, -1, -1, 1, 1, 1, 1, -1];
const cases = [
  ...[[], ["0"], ["0s"], ["7s"], ["17s"]].map(duration => ({
    duration, mode: "create", rate: 8000, channels: 1,
    expected: wave.slice(0, duration[0] === "7s" ? 7 : 13).map(value => value * 2147483647)
  })),
  { duration: ["0s"], mode: "mix", rate: 16000, channels: 2,
    expected: wave.map(value => (value * 2147483647 + 101) / 2) },
  { duration: ["0"], mode: "amod", rate: 16000, channels: 2,
    expected: wave.map(value => value === 1 ? 101 : 0) },
  { duration: ["0s"], mode: "fmod", rate: 16000, channels: 2,
    expected: wave.map(value => value * 101) }
];

for (const { duration, mode, rate, channels, expected } of cases) {
  test(`bundled SoX synth ${duration.join(" ") || "inherited"} ${mode} preserves finite input`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = encodeWav({ sampleRate: rate,
      channels: Array.from({ length: channels }, () => new Float64Array(13).fill(101 / 2 ** 31))
    }, { bitsPerSample: 32 });
    const errors: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/in.wav", input);
      const result = await createSoxCommand().execute({
        command: "sox",
        args: ["/in.wav", "-b", "32", "/out.wav", "synth", ...duration,
          "square", mode, String(rate / 8), "0", "6.25", "50"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(5000),
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.equal(Buffer.concat(errors).toString(), "");
      const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
      assert.equal(pcm.sampleRate, rate);
      assert.deepEqual(pcm.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)),
        Array.from({ length: channels }, () => expected));
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally { await fs.destroy(); }
  });
}
