import { expect, it, onTestFinished } from "vitest";
import { encodeWav, decodePcm } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

async function run(args: string[], input: Uint8Array, limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const previous = new Uint8Array([1, 2, 3]);
  await writeFuseFile(fs, "/input", input);
  await writeFuseFile(fs, "/output", previous);
  const stderr: Uint8Array[] = [],
    stdout: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args,
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: (async function* () {
      yield input;
    })(),
    stdout: {
      write: async (bytes: Uint8Array) => {
        stdout.push(bytes.slice());
      }
    },
    stderr: {
      write: async (bytes: Uint8Array) => {
        stderr.push(bytes.slice());
      }
    }
  } as unknown as CommandContext);
  expect([...(await readFuseFile(fs, "/input"))]).toEqual([...input]);
  const output = await readFuseFile(fs, "/output");
  if (result.exitCode) expect(output).toEqual(previous);
  return {
    ...result,
    output,
    stdout: Buffer.concat(stdout),
    stderr: Buffer.concat(stderr).toString()
  };
}
const wav = encodeWav({ sampleRate: 8000, channels: [new Float64Array([0, 0.25, -0.5])] });
it("converts WAV to raw stdout and raw stdin to WAV", async () => {
  const raw = await run(["input", "-t", "raw", "-B", "-"], wav);
  expect(raw.exitCode).toBe(0);
  expect(raw.stderr).toBe("");
  expect([...raw.stdout]).toEqual([0, 0, 32, 0, 192, 0]);
  const converted = await run(
    ["-t", "raw", "-r", "8000", "-b", "16", "-B", "-", "-t", "wav", "output"],
    raw.stdout
  );
  expect(converted.exitCode).toBe(0);
  expect(converted.stdout).toHaveLength(0);
  expect(converted.stderr).toBe("");
  expect([...decodePcm(converted.output).channels[0]!]).toEqual([0, 0.25, -0.5]);
});
it.each([
  { args: ["input", "-t", "flac", "output"], limits: { maxOutputBytes: 4 } },
  { args: ["input", "-t", "aiff", "output"], limits: { maxSamples: 2 } },
  { args: ["-t", "raw", "input", "-t", "wav", "output"], limits: {} },
  { args: ["input", "-t", "invalid", "output"], limits: {} }
])("preserves output when conversion fails: $args", async ({ args, limits }) => {
  const result = await run(args, wav, limits);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toHaveLength(0);
  expect(result.stderr).toContain("sox:");
});
