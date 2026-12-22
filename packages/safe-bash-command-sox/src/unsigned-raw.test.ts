import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { writeFormat } from "./formats.js";
import { AudioMemory } from "./memory.js";

// Recorded SoX 14.4.2 conversions of -16384, -8192, 0, 8192, 16384.
const signed = "00c000e0000000200040";
const formats = [
  { names: ["fssd", "sou", "u1", "u8", "ub"], hex: "406080a0c0", bits: 8 },
  { names: ["u2", "u16", "uw"], hex: "00400060008000a000c0", bits: 16 },
  { names: ["u3", "u24"], hex: "0000400000600000800000a00000c0", bits: 24 },
  { names: ["u4", "u32"], hex: "000000400000006000000080000000a0000000c0", bits: 32 }
];
const raw = ["-t", "raw", "-e", "signed-integer", "-b", "16", "-L"];

it.each(formats)("checks unsigned $bits-bit output size and work before encoding", ({ bits, hex }) => {
  const pcm = { sampleRate: 8000, channels: [Float64Array.of(-0.5, -0.25, 0, 0.25, 0.5)] };
  const options = { type: "raw", encoding: "unsigned-integer", bits };
  const memory = new AudioMemory();
  const allocate = vi.spyOn(memory, "allocate");
  const size = hex.length / 2;
  expect(() => writeFormat(pcm, options, {}, bits, false, memory, size - 1, () => {}))
    .toThrow("Output byte limit exceeded");
  expect(allocate).not.toHaveBeenCalled();
  expect(() => writeFormat(pcm, options, {}, bits, false, memory, size, samples => {
    if (samples > 4) throw new Error("Audio work limit exceeded");
  })).toThrow("Audio work limit exceeded");
  expect(allocate).not.toHaveBeenCalled();
  const output = writeFormat(pcm, options, {}, bits, false, memory, size, () => {});
  expect(Buffer.from(output).toString("hex")).toBe(hex);
});

async function convert(args: string[], input: string, limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  const inputName = args.find(arg => arg.startsWith("/input."))!;
  const outputName = args.find(arg => arg.startsWith("/output."))!;
  const previous = Buffer.from("keep");
  try {
    await writeFuseFile(fs, inputName, Buffer.from(input, "hex"));
    await writeFuseFile(fs, outputName, previous);
    const stderr: Uint8Array[] = [];
    const result = await createSoxCommand({ limits }).execute({
      args: ["-D", "-r", "8000", "-c", "1", ...args], cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write() { throw new Error("Unexpected stdout"); } },
      stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } }
    } as unknown as CommandContext);
    expect(Buffer.from(await readFuseFile(fs, inputName)).toString("hex")).toBe(input);
    const output = await readFuseFile(fs, outputName);
    if (result.exitCode) expect(Buffer.from(output)).toEqual(previous);
    return { ...result, hex: Buffer.from(output).toString("hex"), stderr: Buffer.concat(stderr).toString() };
  } finally { await fs.destroy(); }
}

for (const { names, hex, bits } of formats) {
  for (const name of names) {
    for (const suffix of [false, true]) {
      it(`converts unsigned ${name} ${suffix ? "suffix" : "type"} in both byte orders and directions`, async () => {
        for (const endian of ["-L", "-B"]) {
          const bytes = Buffer.from(hex, "hex");
          if (endian === "-B")
            for (let i = 0; i < bytes.length; i += bits / 8) bytes.subarray(i, i + bits / 8).reverse();
          const unsigned = bytes.toString("hex");
          const output = suffix ? [endian, `/output.${name}`] : ["-t", name, endian, "/output.wav"];
          const input = suffix ? [endian, `/input.${name}`] : ["-t", name, endian, "/input.wav"];
          expect(await convert([...raw, "/input.wav", ...output], signed)).toMatchObject({ exitCode: 0, hex: unsigned, stderr: "" });
          expect(await convert([...input, ...raw, "/output.wav"], unsigned)).toMatchObject({ exitCode: 0, hex: signed, stderr: "" });
        }
      });
    }
  }
}

it.each([
  { limits: { maxSamples: 1 }, message: "sample limit" },
  { limits: { maxWorkSamples: 1 }, message: "work limit" },
  { limits: { maxOutputBytes: 1 }, message: "Output byte limit" }
])("preserves existing output on unsigned raw budget failure: $limits", async ({ limits, message }) => {
  for (const { names, hex } of formats) {
    const name = names[0]!;
    for (const [args, input] of [
      [[...raw, "/input.wav", "-t", name, "/output.wav"], signed],
      [["-t", name, "-L", "/input.wav", ...raw, "/output.wav"], hex]
    ] as const) {
      const result = await convert([...args], input, limits);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(message);
    }
  }
});

it("preserves signed aliases and explicit types across unsigned filename suffixes", async () => {
  expect(await convert(["-t", "s16", "-L", "/input.u8", "-t", "u8", "/output.s16"], signed))
    .toMatchObject({ exitCode: 0, hex: formats[0]!.hex, stderr: "" });
  expect(await convert(["-t", "u8", "/input.s16", "-t", "s16", "-L", "/output.u8"], formats[0]!.hex))
    .toMatchObject({ exitCode: 0, hex: signed, stderr: "" });
});
