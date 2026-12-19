import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

const rails = [-2147483648, 2147483647, 0, 0];

async function report(pattern: number[], channels: number, options: string[], source = "/in.wav") {
  const pcm = {
    sampleRate: 8000,
    channels: Array.from({ length: channels }, () =>
      Float64Array.from({ length: 16 }, (_, i) => pattern[i % pattern.length]! / 2147483648))
  };
  const input = encodeWav(pcm, { bitsPerSample: 32 });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.wav", input);
    const errors: Uint8Array[] = [];
    const result = await createSoxCommand().execute({
      command: "sox",
      args: ["-t", "wav", source, "-b", "32", "/out.wav", "stats", ...options],
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {
        if (source === "-") {
          for (let offset = 0; offset < input.length; offset += 37) yield input.subarray(offset, offset + 37);
        }
      })(),
      stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    const stderr = Buffer.concat(errors).toString();
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(decodePcm(await readFuseFile(fs, "/out.wav")), pcm);
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    return stderr.split("\n").filter(row =>
      ["DC offset", "Min level", "Max level"].some(label => row.startsWith(label)));
  } finally {
    await fs.destroy();
  }
}

// SoX stats keeps a leading space separate from each integer's minimum width of nine.
for (const channels of [1, 2, 6]) {
  for (const source of ["/in.wav", "-"]) {
    test(`bundled SoX stats separates full-width PCM32 columns for ${channels} channels from ${source}`, async () => {
      const columns = channels === 1 ? 1 : channels + 1;
      assert.deepEqual(await report(rails, channels, ["-b", "32"], source), [
        "DC offset " + "         0".repeat(columns),
        "Min level " + " -2147483648".repeat(columns),
        "Max level " + " 2147483647".repeat(columns)
      ]);
    });
  }
}

for (const { options, min, max } of [
  { options: ["-b", "8"], min: "      -128", max: "       127" },
  { options: ["-b", "16"], min: "    -32768", max: "     32767" },
  { options: ["-x", "32"], min: " -80000000", max: "  7fffffff" },
  { options: ["-b", "8", "-x", "16"], min: "     -8000", max: "      7fff" },
  { options: ["-x", "8", "-b", "16"], min: "       -80", max: "        7f" }
]) {
  test(`bundled SoX stats preserves integer display and precedence for ${options.join(" ")}`, async () => {
    assert.deepEqual(await report(rails, 2, options), [
      "DC offset " + "         0".repeat(3),
      "Min level " + min.repeat(3),
      "Max level " + max.repeat(3)
    ]);
  });
}

for (const { pattern, dc, min } of [
  { pattern: [-8388608, -25165824], dc: "        -1", min: "        -1" },
  { pattern: [-8388608], dc: "         0", min: "         0" }
]) {
  test(`bundled SoX stats rounds negative half steps toward positive infinity for ${pattern}`, async () => {
    assert.deepEqual(await report(pattern, 1, ["-b", "8"]), [
      "DC offset " + dc,
      "Min level " + min,
      "Max level          0"
    ]);
  });
}
