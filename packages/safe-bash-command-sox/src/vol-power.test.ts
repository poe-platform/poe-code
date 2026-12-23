import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./vol-power-reference.json" with { type: "json" };

async function run(fixture: typeof reference.cases[number], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [name, hex] of Object.entries(fixture.files))
    await writeFuseFile(fs, name, Buffer.from(hex, "hex"));
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/output.wav", previous);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    command: "sox", args: fixture.args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async bytes => { stdout.push(bytes.slice()); } },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext);
  const bytes = await readFuseFile(fs, "/output.wav");
  if (result.exitCode) expect(bytes).toEqual(previous);
  expect(Buffer.concat(stdout)).toHaveLength(0);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

it.each(reference.cases)("matches recorded signed power gain: $name", async fixture => {
  const result = await run(fixture, {
    maxSamples: 64, maxWorkSamples: 1024, maxInputBytes: 256, maxOutputBytes: 256
  });
  expect(result.exitCode, result.stderr).toBe(fixture.code);
  expect(Buffer.from(result.bytes).toString("hex")).toBe(fixture.hex);
  expect(result.stderr).toBe(fixture.stderr);
});

it.each([["NaN", "power"], ["Infinity", "power"], ["-Infinity", "power"],
  ["2dB", "power"], ["2", "power", "0"]])("rejects invalid power arguments: %j", async (...args) => {
  const fixture = reference.cases[0]!;
  const result = await run({ ...fixture, args: [...fixture.args.slice(0, -2), ...args] });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("vol");
});

it.each([
  { limits: { maxSamples: 63 }, error: "sample limit" },
  { limits: { maxWorkSamples: 128 }, error: "work limit" },
  { limits: { maxOutputBytes: 255 }, error: "Output byte limit" }
])("enforces $error without replacing output", async ({ limits, error }) => {
  const result = await run(reference.cases[0]!, limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
});
