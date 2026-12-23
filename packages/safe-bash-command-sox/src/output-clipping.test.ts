import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { processAudio } from "./process.js";
import reference from "./output-clipping-reference.json" with { type: "json" };

async function run(input: Uint8Array, args: string[], output: string, limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", input);
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/" + output, previous);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    command: "sox", args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async bytes => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext);
  const bytes = output === "-" ? Buffer.concat(stdout) : await readFuseFile(fs, "/" + output);
  expect(Buffer.from(await readFuseFile(fs, "/in.wav"))).toEqual(Buffer.from(input));
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

const samples = [2147483647, 2147450880, 2147450879, -2147483648, 0];
const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.from(samples, s => s / 2 ** 31)] },
  { bitsPerSample: 32 });

it.each(["raw", "wav"])("reports PCM16 %s output clipping at the exact rounding boundary", async type => {
  const output = `out.${type}`;
  const result = await run(input, ["-D", "in.wav", "-t", type, "-e", "signed-integer", "-b", "16", "-L", output], output);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe(`sox WARN sox: \`${output}' output clipped 2 samples; decrease volume?\n`);
  if (type === "raw") expect(Buffer.from(result.bytes).toString("hex")).toBe("ff7fff7fff7f00800000");
  else expect(Array.from(decodePcm(result.bytes).channels[0]!, s => s * 32768))
    .toEqual([32767, 32767, 32767, -32768, 0]);
});

it.each(["signed-integer", "floating-point"])("does not report narrowing clips for 32-bit %s", async encoding => {
  const result = await run(input, ["-D", "in.wav", "-b", "32", "-e", encoding, "out.wav"], "out.wav");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  if (encoding === "signed-integer") expect(Array.from(decodePcm(result.bytes).channels[0]!, s => s * 2 ** 31)).toEqual(samples);
});

it.each(reference)("preserves recorded SoX 14.4.2 shelf PCM and warning order: $name", async fixture => {
  const result = await run(Buffer.from(fixture.inputHex, "hex"), fixture.args, "out.raw");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(Buffer.from(result.bytes).toString("hex")).toBe(fixture.hex);
  expect(result.stderr).toBe(fixture.stderr);
});

it.each([{ maxOutputBytes: 9 }, { maxSamples: 4 }, { maxWorkSamples: 1 }])(
  "preserves existing output and omits clipping warnings on budget rejection: %j", async limits => {
    const result = await run(input, ["-D", "in.wav", "-b", "16", "out.raw"], "out.raw", limits);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("limit exceeded");
    expect(result.stderr).not.toContain("output clipped");
  });

it.each(["-G", "--norm"])("counts clipping after %s output gain", async option => {
  const result = await run(input, ["-D", option, "in.wav", "-b", "16", "out.raw"], "out.raw");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
});

it.each([
  { output: "-", args: ["-"], expected: "ff7fff7fff7f00800000", count: 2 },
  { output: "clip01.raw", args: ["clip%n.raw", "trim", "0", "1s", ":", "newfile", ":", "trim", "0", "4s"], expected: "ff7f", count: 1 }
])("names the actual output for $output", async ({ output, args, expected, count }) => {
  const result = await run(input, ["-D", "in.wav", "-t", "raw", "-b", "16", ...args], output);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(Buffer.from(result.bytes).toString("hex")).toBe(expected);
  expect(result.stderr).toBe(`sox WARN sox: \`${output}' output clipped ${count} samples; decrease volume?\n` +
    (output === "-" ? "" : "sox WARN sox: `clip02.raw' output clipped 1 samples; decrease volume?\n"));
});

it("discards clipping counts with a replaced sequence output", () => {
  const quiet = encodeWav({ sampleRate: 16000, channels: [Float64Array.of(0)] }, { bitsPerSample: 32 });
  const result = processAudio([input, quiet], [], { type: "raw", bits: 16 }, { maxSamples: 10 }, [], { combine: "sequence" });
  expect(result.outputClips).toEqual([0]);
  expect(result.outputs).toEqual([Uint8Array.of(0, 0)]);
});

it.each([8, 16, 24])("counts PCM%d quantization clips across both channels and each integer encoder", bits => {
  const threshold = 2 ** 31 - 2 ** (31 - bits);
  const channel = Float64Array.from([2 ** 31 - 1, threshold, threshold - 1, -(2 ** 31), 0], s => s / 2 ** 31);
  const source = encodeWav({ sampleRate: 8000, channels: [channel, channel.slice().reverse()] }, { bitsPerSample: 32 });
  for (const type of ["raw", "aiff", "wav"])
    expect(processAudio([source], [], { type, bits }, { maxSamples: 10 }).outputClips, type).toEqual([4]);
});

it("counts output clips after an amplifying final normalization", async () => {
  const result = await run(input, ["-D", "--norm=6", "in.wav", "-b", "16", "out.raw"], "out.raw");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("sox WARN gain: gain clipped 4 samples; decrease volume?\n" +
    "sox WARN sox: `out.raw' output clipped 3 samples; decrease volume?\n");
});
