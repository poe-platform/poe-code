import { createHash } from "node:crypto";
import { expect, it, onTestFinished, vi } from "vitest";
import { allMediaAsts, auAst, wavAst } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { processAudio } from "./process.js";
import reference from "./g711-reference.json" with { type: "json" };

const configurations = ["raw", "wav", "au"].flatMap(type =>
  ["mu-law", "a-law"].map(encoding => ({ type, encoding })));
const raw = allMediaAsts();
const formats = { wav: wavAst(), au: auAst() };

function payload(bytes: Uint8Array, type: string) {
  if (type === "raw") return bytes;
  const doc = formats[type as keyof typeof formats].parse(bytes, { decodeAudio: false });
  return Buffer.concat(doc.tracks[0]!.samples.map(sample => sample.data));
}

async function run(input: Uint8Array, type: string, encoding: string,
  limits: Partial<SoxLimits> = {}, memoryBudget?: CommandContext["memoryBudget"]) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.raw", input);
  await writeFuseFile(fs, "/out", previous);
  const stderr: Uint8Array[] = [];
  const stdout = vi.fn(async (_bytes: Uint8Array) => {});
  const result = await createSoxCommand({ limits }).execute({
    command: "sox", cwd: "/", env: {}, fs,
    args: ["-D", "-t", "raw", "-r", "8000", "-c", "1", "-e", "signed-integer", "-b", "16", "-L", "in.raw",
      "-t", type, "-e", encoding, "-b", "8", "out"],
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: stdout }, stderr: { write: async bytes => { stderr.push(bytes.slice()); } },
    ...(memoryBudget ? { memoryBudget } : {})
  });
  expect(await readFuseFile(fs, "/in.raw")).toEqual(input);
  expect(stdout).not.toHaveBeenCalled();
  const output = await readFuseFile(fs, "/out");
  if (result.exitCode) expect(output).toEqual(previous);
  return { ...result, output, stderr: Buffer.concat(stderr).toString() };
}

it.each(configurations)("uses SoX quantization for the minimal $encoding $type sample", async ({ type, encoding }) => {
  const result = await run(Uint8Array.of(encoding === "mu-law" ? 2 : 12, 0), type, encoding);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect([...payload(result.output, type)]).toEqual([encoding === "mu-law" ? 0xfe : 0xd4]);
});

// Native output hashes cover every PCM16 value and the PCM32 values immediately
// below, at and above every 14/13-bit narrowing half-step, plus both endpoints.
it.each(reference.sweeps.flatMap(sweep => ["raw", "wav", "au"].flatMap(type =>
  [1, 2].map(channels => ({ ...sweep, type, channels })))))(
  "matches native SoX for the PCM$bits $encoding sweep in $channels-channel $type", ({ encoding, bits, samples, sha256, type, channels }) => {
    const scale = encoding === "mu-law" ? 8192 : 4096;
    const values = bits === 16 ? Array.from({ length: 65536 }, (_, index) => index - 32768)
      : [-2147483648, ...Array.from({ length: scale * 2 }, (_, index) => index - scale + 1)
        .flatMap(sample => [-1, 0, 1].map(delta => sample * (2147483648 / scale) - 1073741824 / scale + delta)), 2147483647];
    expect(values).toHaveLength(samples);
    const input = Buffer.alloc(values.length * bits / 8);
    values.forEach((sample, index) => bits === 16 ? input.writeInt16LE(sample, index * 2) : input.writeInt32LE(sample, index * 4));
    const result = processAudio([input], [], { type, encoding, bits: 8 }, { maxSamples: samples },
      [{ type: "raw", encoding: "signed-integer", bits, rate: 8000, channels, endian: "le" }]);
    expect(result.exitCode).toBe(0);
    const output = payload(result.outputs[0]!, type);
    expect(output).toHaveLength(samples);
    expect(createHash("sha256").update(output).digest("hex")).toBe(sha256);
  }
);

it.each(configurations)("keeps the shared FFmpeg $encoding $type quantizer", ({ type, encoding }) => {
  const input = Uint8Array.of(encoding === "mu-law" ? 2 : 12, 0);
  const doc = raw.find(format => format.id === "s16le")!.parse(input, { sampleRate: 8000, channels: 1 });
  const codec = encoding === "mu-law" ? "mulaw" : "alaw";
  const format = type === "raw" ? raw.find(format => format.id === codec)! : formats[type as keyof typeof formats];
  expect([...payload(format.serialize(doc, { audioCodec: `pcm_${codec}` }), type)])
    .toEqual([encoding === "mu-law" ? 0xff : 0xd5]);
});

it.each(configurations.flatMap(config => [1, 2].map(channels => ({ ...config, channels }))))(
  "preserves all $encoding decoder codewords in $channels-channel $type", ({ type, encoding, channels }) => {
    const input = Uint8Array.from({ length: 256 }, (_, code) => code);
    const format = raw.find(format => format.id === (encoding === "mu-law" ? "mulaw" : "alaw"))!;
    const doc = format.parse(input, { sampleRate: 8000, channels, decodeAudio: false });
    const wrapped = type === "raw" ? input : formats[type as keyof typeof formats].serialize(doc, { audioCodec: "copy" });
    const result = processAudio([wrapped], [], { type: "raw", bits: 16, endian: "le" }, { maxSamples: 256 },
      [{ type, encoding, bits: 8, rate: 8000, channels }]);
    const decoded = Buffer.from(result.outputs[0]!);
    expect(decoded.length).toBe(512);
    for (let byte = 0; byte < 256; byte++) {
      const code = byte ^ (encoding === "mu-law" ? 255 : 85);
      const exponent = (code >> 4) & 7;
      const magnitude = encoding === "mu-law" ? ((code & 15) * 8 + 132) * 2 ** exponent - 132
        : exponent === 0 ? (code & 15) * 16 + 8 : ((code & 15) * 16 + 264) * 2 ** (exponent - 1);
      const negative = encoding === "mu-law" ? code & 128 : !(code & 128);
      expect(decoded.readInt16LE(byte * 2)).toBe(negative ? 0 - magnitude : magnitude);
    }
  }
);

it.each(configurations)("preserves admission and cleanup for $encoding $type", async ({ type, encoding }) => {
  const input = Uint8Array.of(2, 0, 12, 0, 254, 255, 244, 255);
  for (const limits of [{ maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxSamples: 1 }, { maxWorkSamples: 1 }]) {
    const result = await run(input, type, encoding, limits);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/limit|EFBIG|exceed/i);
  }
  let reservations = 0;
  const releases: ReturnType<typeof vi.fn>[] = [];
  const accepted = await run(input, type, encoding, {}, { reserve: () => {
    reservations++;
    const release = vi.fn();
    releases.push(release);
    return release;
  } });
  expect(accepted).toMatchObject({ exitCode: 0, stderr: "" });
  const exact = await run(input, type, encoding, { maxOutputBytes: accepted.output.length });
  expect(exact).toMatchObject({ exitCode: 0, stderr: "", output: accepted.output });
  expect((await run(input, type, encoding, { maxOutputBytes: accepted.output.length - 1 })).exitCode).toBe(1);
  expect(reservations).toBeGreaterThan(0);
  for (const release of releases) expect(release).toHaveBeenCalledOnce();
  for (let denyAt = 0; denyAt < reservations; denyAt++) {
    let calls = 0;
    const releases: ReturnType<typeof vi.fn>[] = [];
    const denied = await run(input, type, encoding, {}, { reserve: () => {
      if (calls++ === denyAt) throw new Error("shared memory exhausted");
      const release = vi.fn();
      releases.push(release);
      return release;
    } });
    expect(denied.exitCode).toBe(1);
    expect(denied.stderr).toContain("shared memory exhausted");
    for (const release of releases) expect(release).toHaveBeenCalledOnce();
  }
});
