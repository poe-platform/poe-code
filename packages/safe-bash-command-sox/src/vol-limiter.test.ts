import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./vol-limiter-reference.json" with { type: "json" };

async function run(fixture: typeof reference.cases[number], limits: Partial<SoxLimits> = {}, maxMemory = 1024 * 1024) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = Buffer.from(reference.inputs[fixture.input as keyof typeof reference.inputs], "hex");
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.raw", input);
  await writeFuseFile(fs, "/output.wav", previous);
  const format = ["-t", "raw", "-r", String(fixture.rate), "-c", "2", "-b", "32", "-e", "signed-integer", "-L"];
  const stderr: Uint8Array[] = [];
  const stdout: Uint8Array[] = [];
  let retained = 0;
  const result = await createSoxCommand({ limits: {
    maxSamples: 64, maxWorkSamples: 1024, maxInputBytes: 256, maxOutputBytes: 256, ...limits
  } }).execute({
    command: "sox", args: ["-D", ...format, "/in.raw", ...format, "/output.wav", ...fixture.effects],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async bytes => { stdout.push(bytes.slice()); } },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } },
    memoryBudget: { reserve(bytes) {
      if (retained + bytes > maxMemory) throw new Error("Audio memory limit exceeded");
      retained += bytes;
      return () => { retained -= bytes; };
    } }
  } satisfies CommandContext);
  const output = await readFuseFile(fs, "/output.wav");
  expect(Buffer.from(await readFuseFile(fs, "/in.raw"))).toEqual(input);
  expect(stdout).toEqual([]);
  expect(retained).toBe(0);
  if (result.exitCode) expect(output).toEqual(previous);
  else expect(output).toHaveLength(input.length);
  return { ...result, output: Buffer.from(output).toString("hex"), stderr: Buffer.concat(stderr).toString() };
}

it.each(reference.cases)("matches recorded limiter exit and PCM: $name", async fixture => {
  const result = await run(fixture);
  expect(result.exitCode, result.stderr).toBe(fixture.exitCode);
  if (fixture.exitCode === 0) {
    expect(result.output).toBe(fixture.hex);
    expect(result.stderr).toBe(fixture.stderr);
  } else expect(result.stderr).toContain("vol");
});

it.each([
  ["4", "power", "0.5"],
  ["6.020599913279624", "dB", "0.5"],
  ["6.020599913279624dB", "0.5"]
])("limits equivalent power and dB gains: %j", async (...args) => {
  const fixture = reference.cases[3]!;
  const result = await run({ ...fixture, effects: ["vol", ...args] });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.output).toBe(fixture.hex);
  expect(result.stderr).toBe(fixture.stderr);
});

it.each([
  ["2", "amplitude", "-0.5"], ["2", "amplitude", "1.5"],
  ["2", "amplitude", "NaN"], ["2", "amplitude", "Infinity"],
  ["0.5", "amplitude", "0.5"], ["-0.5", "amplitude", "0.5"],
  ["2", "amplitude", "0.5", "extra"]
])("rejects invalid limiter arguments without replacing output: %j", async (...args) => {
  const result = await run({ ...reference.cases[3]!, effects: ["vol", ...args] });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("vol");
});

it.each([
  { limits: { maxSamples: 63 }, error: "sample limit" },
  { limits: { maxWorkSamples: 191 }, error: "work limit" },
  { limits: { maxOutputBytes: 255 }, error: "byte limit" },
  { limits: {}, maxMemory: 1280, error: "memory limit" }
])("bounds limiter processing by the $error", async ({ limits, maxMemory, error }) => {
  const result = await run(reference.cases[3]!, limits, maxMemory);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
});
