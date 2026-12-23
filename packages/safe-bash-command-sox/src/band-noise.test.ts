import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./band-noise-reference.json" with { type: "json" };

async function run(args: string[], input: string, bits = 32, limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const bytes = Buffer.from(input, "hex");
  const sentinel = new Uint8Array([1, 2, 3]);
  await writeFuseFile(fs, "/in.wav", bytes);
  await writeFuseFile(fs, "/out.raw", sentinel);
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["-D", "in.wav", "-t", "raw", "-e", "signed-integer", "-b", String(bits), "-L", "out.raw", ...args],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: { write: async (chunk: Uint8Array) => { stderr.push(chunk.slice()); } }
  } as unknown as CommandContext);
  expect(Buffer.from(await readFuseFile(fs, "/in.wav"))).toEqual(bytes);
  const output = await readFuseFile(fs, "/out.raw");
  if (result.exitCode) expect(output).toEqual(sentinel);
  return { ...result, output: Buffer.from(output).toString("hex"), stderr: Buffer.concat(stderr).toString() };
}

it.each(reference.cases)("matches native band PCM and frame count: $name", async (entry) => {
  const result = await run(entry.args, reference.inputs[entry.input]!, entry.bits);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.output).toBe(entry.output);
});

it.each([
  { key: "maxInputBytes", value: 60, error: "file too large" },
  { key: "maxOutputBytes", value: 16, error: "Output byte limit" },
  { key: "maxSamples", value: 4, error: "sample limit" },
  { key: "maxWorkSamples", value: 45, error: "work limit" }
] as const)("admits band -n at $key and rejects one below transactionally", async ({ key, value, error }) => {
  const args = ["band", "-n", "2000", "2000h"];
  const accepted = await run(args, reference.inputs[0]!, 32, { [key]: value });
  expect(accepted.exitCode, accepted.stderr).toBe(0);
  expect(accepted.output).toBe("830a4d1f000000009f407ef900000000");
  const rejected = await run(args, reference.inputs[0]!, 32, { [key]: value - 1 });
  expect(rejected.exitCode).toBe(1);
  expect(rejected.stderr).toContain(error);
});

it.each([
  ["-n"], ["-n", "-n", "2000"], ["2000", "-n"],
  ["-n", "4000"], ["-n", "2000", "0h"],
  ["-n", "2000", "NaNq"], ["-n", "2000", "1q", "extra"]
])("rejects invalid noise-mode parameters transactionally: %j", async (...args) => {
  const result = await run(["band", ...args], reference.inputs[0]!);
  expect(result.exitCode).toBe(1);
});

it("counts clipped noise-mode samples without clipping the feedback state", async () => {
  const input = Buffer.from(reference.inputs[0]!, "hex");
  for (let offset = 44; offset < input.length - 4; offset += 4) input.writeInt32LE(1610612736, offset);
  const result = await run(["band", "-n", "1000", "1000h"], input.toString("hex"));
  expect(result.exitCode, result.stderr).toBe(0);
  // Independent band.h recurrence for [0.75, 0.75, 0.75, 0]: only the third sample exceeds 1.
  expect(result.output).toBe("0196cf430fbadf7fffffff7f27a5b24a");
  expect(result.stderr).toBe("sox WARN band: band clipped 1 samples; decrease volume?\n");
});
