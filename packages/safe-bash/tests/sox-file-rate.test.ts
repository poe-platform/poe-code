import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav, probeAudio } from "../src/audio-ast.js";

async function run(fs: ReturnType<typeof createMemoryFuseFileSystem>, args: string[]) {
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand().execute({
    command: "sox", args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
  });
  return { ...result, stderr: Buffer.concat(stderr).toString() };
}

// SoX 14.4.2 sox.c accepts a positive file rate with an optional lowercase k,
// including whitespace before the suffix. Identity rates preserve PCM exactly.
test("published SoX accepts numeric and kilohertz file rates without changing WAV samples", async () => {
  const fs = createMemoryFuseFileSystem();
  const samples = Float64Array.from({ length: 48 }, (_, i) =>
    [-8192, -4096, 0, 4096, 8192, 0][i % 6]! / 32768);
  try {
    for (const rate of [8000, 44100, 48000]) {
      const pcm = { sampleRate: rate, channels: [samples] };
      const input = encodeWav(pcm, { bitsPerSample: 16 });
      await writeFuseFile(fs, "/in.wav", input);
      const khz = (rate / 1000).toFixed(1);
      for (const value of [String(rate), `${khz}k`, `${khz} k`, `${khz}\tk`, ...(rate === 8000 ? ["8k"] : [])]) {
        for (const position of ["input", "output"]) {
          const command = position === "input"
            ? ["-r", value, "/in.wav", "/out.wav"]
            : ["/in.wav", "-r", value, "/out.wav"];
          const result = await run(fs, command);
          assert.equal(result.exitCode, 0, `${command}: ${result.stderr}`);
          assert.equal(result.stderr, "");
          const output = await readFuseFile(fs, "/out.wav");
          assert.deepEqual(decodePcm(output), pcm, command.join(" "));
          assert.equal(probeAudio(output).streams[0]!.bitsPerSample, 16, command.join(" "));
          assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
        }
      }
    }
  } finally {
    await fs.destroy();
  }
});

test("published SoX rejects invalid file-rate suffixes without replacing output", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(0, 0.25)] });
  const previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/in.wav", input);
    await writeFuseFile(fs, "/out.wav", previous);
    for (const value of ["8K", "8kk", "8khz", "k", "0k", "-8k"]) {
      for (const command of [
        ["-r", value, "/in.wav", "/out.wav"],
        ["/in.wav", "-r", value, "/out.wav"]
      ]) {
        const result = await run(fs, command);
        assert.equal(result.exitCode, 1, command.join(" "));
        assert.match(result.stderr, /Rate value/);
        assert.deepEqual(await readFuseFile(fs, "/out.wav"), previous, command.join(" "));
      }
    }
  } finally {
    await fs.destroy();
  }
});
