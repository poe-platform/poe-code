import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { readFormat } from "./formats.js";

// Recorded SoX 14.4.2 stdout, plus an independently authored minimal AIFF.
// Native stdin and saved-file readers return the same eight PCM16 samples.
const fixtures = [
  { name: "authored AIFF", hex: "464f524d7f00002e41494646434f4d4d0000001200013f8000000010400bfa0000000000000053534e447f00000800000000000000001234dcbb0456f8983456ba990678f766" },
  { name: "native AIFF with COMT", hex: "464f524d7f00005041494646434f4d540000001a0001e74ac2100000001050726f63657373656420627920536f58434f4d4d0000001200013f8000000010400bfa0000000000000053534e447f00000800000000000000001234dcbb0456f8983456ba990678f766" },
  { name: "native AIFC NONE", hex: "464f524d7f00004e414946434656455200000004a2805140434f4d4d0000002600013f8000000010400bfa000000000000004e4f4e450e6e6f7420636f6d707265737365640053534e447f00000800000000000000001234dcbb0456f8983456ba990678f766" },
  { name: "native AIFC fl32", hex: "464f524d7f000054414946434656455200000004a2805140434f4d4d0000002c00011fc000000020400bfa00000000000000666c33321533322d62697420666c6f6174696e6720706f696e7453534e447f00000800000000000000003e11a000be8d14003d0ac000bd6d00003ed15800bf0ace003d4f0000bd89a000" },
  { name: "native AIFC fl64", hex: "464f524d7f000054414946434656455200000004a2805140434f4d4d0000002c00010fe000000040400bfa00000000000000666c36341536342d62697420666c6f6174696e6720706f696e7453534e447f00000800000000000000003fc2340000000000bfd1a280000000003fa1580000000000bfada000000000003fda2b0000000000bfe159c0000000003fa9e00000000000bfb1340000000000" }
];
const expected = Buffer.from("3412bbdc560498f8563499ba780666f7", "hex");

async function run(input: Uint8Array, path = "-", limits: Partial<SoxLimits> = {}, maxMemory = 1024 * 1024) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input.aiff", input);
  const previous = new Uint8Array([1, 2, 3]);
  await writeFuseFile(fs, "/output.raw", previous);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  let live = 0;
  const result = await createSoxCommand({ limits: { maxSamples: 8, maxWorkSamples: 4096, ...limits } }).execute({
    args: ["-D", "-t", "aiff", path, "-t", "raw", "-e", "signed-integer", "-b", "16", "-L", path === "-" ? "-" : "output.raw"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () { yield input.subarray(0, 31); yield input.subarray(31); })(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } },
    memoryBudget: { reserve(bytes: number) {
      if (live + bytes > maxMemory) throw new Error("Shared memory limit exceeded");
      live += bytes;
      return () => { live -= bytes; };
    } }
  } as unknown as CommandContext);
  expect(live).toBe(0);
  expect(await readFuseFile(fs, "/input.aiff")).toEqual(new Uint8Array(input));
  const output = await readFuseFile(fs, "/output.raw");
  if (result.exitCode) {
    expect(stdout).toHaveLength(0);
    expect(output).toEqual(previous);
  }
  return { ...result, stderr: Buffer.concat(stderr).toString(), output: path === "-" ? Buffer.concat(stdout) : Buffer.from(output) };
}

it.each(fixtures.flatMap(fixture => ["-", "input.aiff"].map(path => ({ ...fixture, path }))))(
  "decodes $name from $path within actual audio budgets", async ({ hex, path }) => {
    expect(await run(Buffer.from(hex, "hex"), path)).toEqual({ exitCode: 0, stderr: "", output: expected });
  }
);

it("keeps complete AIFF correct", async () => {
  const input = Buffer.from(fixtures[0]!.hex, "hex");
  input.writeUInt32BE(input.length - 8, 4);
  input.writeUInt32BE(8, 22);
  input.writeUInt32BE(24, 42);
  expect(await run(input, "input.aiff")).toEqual({ exitCode: 0, stderr: "", output: expected });
});

it.each([
  { limits: { maxSamples: 7 } },
  { limits: { maxInputBytes: 69 } },
  { limits: { maxWorkSamples: 7 } },
  { limits: { maxOutputBytes: 15 } },
  { limits: {}, maxMemory: 2400 }
])("rejects actual low budgets without publishing audio: %j", async ({ limits, maxMemory }) => {
  const result = await run(Buffer.from(fixtures[0]!.hex, "hex"), "input.aiff", limits, maxMemory);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(limits.maxInputBytes ? "file too large" : "limit exceeded");
});

it("charges actual decoded frames to the work budget", () => {
  expect(() => readFormat(Buffer.from(fixtures[0]!.hex, "hex"), {}, 8, samples => {
    if (samples > 7) throw new Error("Audio work limit exceeded");
  })).toThrow("Audio work limit exceeded");
});

it("counts complete stereo frames across multiple packets and ignores an incomplete tail", async () => {
  const header = Buffer.from(fixtures[0]!.hex, "hex").subarray(0, 54);
  header.writeUInt16BE(2, 20);
  header.writeUInt32BE(0x1fc00000, 22);
  const input = Buffer.concat([header, ...Array.from({ length: 300 }, () => Buffer.from("1234dcbb0456f8983456ba990678f766", "hex")), Buffer.from([0x12, 0x34])]);
  const result = await run(input, "input.aiff", { maxSamples: 2400, maxWorkSamples: 65536 });
  expect(result).toEqual({ exitCode: 0, stderr: "", output: Buffer.concat(Array.from({ length: 300 }, () => expected)) });
  const rejected = await run(input, "input.aiff", { maxSamples: 2399, maxWorkSamples: 65536 });
  expect(rejected.exitCode).toBe(1);
  expect(rejected.stderr).toContain("Audio sample limit exceeded");
});

it("does not undercharge PCM when COMM understates the payload", () => {
  const input = Buffer.from(fixtures[0]!.hex, "hex");
  input.writeUInt32BE(1, 22);
  expect(() => readFormat(input, {}, 7, () => {})).toThrow("Audio sample limit exceeded");
});

it.each([8, 30, 50])("still rejects truncated AIFF headers at byte %i", async length => {
  const result = await run(Buffer.from(fixtures[0]!.hex, "hex").subarray(0, length));
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("AIFF");
});
