import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { allMediaAsts } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

vi.mock("@poe-code/mp4-ast", async importOriginal => {
  const actual = await importOriginal<typeof import("@poe-code/mp4-ast")>();
  const formats = actual.allMediaAsts().map(format => ({ ...format, serialize: vi.fn(format.serialize) }));
  return { ...actual, allMediaAsts: () => formats };
});
afterEach(() => vi.clearAllMocks());

// Recorded SoX 14.4.2 -D conversions of -16384,-8192,0,8192,16384 PCM16.
const pcm16 = "00c000e0000000200040";
const formats = [
  { names: ["s1", "s8", "sb"], hex: "c0e0002040", width: 1 },
  { names: ["s2", "s16", "sw"], hex: pcm16, width: 2 },
  { names: ["s3", "s24"], hex: "0000c00000e0000000000020000040", width: 3 },
  { names: ["s4", "s32", "sl"], hex: "000000c0000000e0000000000000002000000040", width: 4 },
  { names: ["f4", "f32"], hex: "000000bf000080be000000000000803e0000003f", width: 4 },
  { names: ["f8", "f64"], hex: "000000000000e0bf000000000000d0bf0000000000000000000000000000d03f000000000000e03f", width: 8 }
];
const raw16 = ["-t", "raw", "-e", "signed-integer", "-b", "16", "-L"];

async function run(args: string[], hex: string, limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const inputName = args.find(arg => arg.startsWith("/in."))!;
  const outputName = args.at(-1)!;
  const input = Buffer.from(hex, "hex"), previous = Buffer.from("keep");
  await writeFuseFile(fs, inputName, input);
  await writeFuseFile(fs, outputName, previous);
  const stderr: Uint8Array[] = [], stdout: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    command: "sox", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
  } satisfies CommandContext);
  const output = Buffer.from(await readFuseFile(fs, outputName));
  expect(Buffer.from(await readFuseFile(fs, inputName))).toEqual(input);
  expect(stdout).toEqual([]);
  if (result.exitCode) expect(output).toEqual(previous);
  return { ...result, output: output.toString("hex"), stderr: Buffer.concat(stderr).toString() };
}

it.each(formats.flatMap(({ names, hex }) => names.flatMap(name => ["type", "suffix"].flatMap(route =>
  ["input", "output"].map(direction => ({ name, hex, route, direction }))
))))("converts raw $name $route $direction", async ({ name, hex, route, direction }) => {
  const alias = route === "type" ? ["-t", name] : [];
  const args = direction === "input"
    ? ["-D", "-r", "8000", "-c", "1", ...alias, `/in.${route === "type" ? "wav" : name}`, ...raw16, "/out.raw"]
    : ["-D", "-r", "8000", "-c", "1", ...raw16, "/in.wav", ...alias, `/out.${route === "type" ? "raw" : name}`];
  expect(await run(args, direction === "input" ? hex : pcm16)).toEqual({
    exitCode: 0, output: direction === "input" ? pcm16 : hex, stderr: ""
  });
});

it.each(formats.flatMap(format => ["-L", "-B", "-x"].map(endian => ({ ...format, endian }))))(
  "preserves $width-byte raw PCM byte order with $endian", async ({ names, hex, width, endian }) => {
    const bytes = Buffer.from(hex, "hex");
    if (endian !== "-L") for (let offset = 0; offset < bytes.length; offset += width)
      bytes.subarray(offset, offset + width).reverse();
    const output = await run(["-D", "-r", "8000", "-c", "1", ...raw16, "/in.wav",
      "-t", names[0]!, endian, "/out.raw"], pcm16);
    expect(output).toEqual({ exitCode: 0, output: bytes.toString("hex"), stderr: "" });
    expect(await run(["-D", "-r", "8000", "-c", "1", "-t", names[0]!, endian, "/in.wav",
      ...raw16, "/out.raw"], bytes.toString("hex"))).toEqual({ exitCode: 0, output: pcm16, stderr: "" });
  }
);

it.each(formats.flatMap(({ names, hex }) => [
  { maxSamples: 4 }, { maxWorkSamples: 1 }, { maxOutputBytes: 1 }
].flatMap(limits => ["input", "output"].map(direction => ({ name: names[0]!, hex, limits, direction })))))
("keeps output intact when $name $direction exceeds $limits", async ({ name, hex, limits, direction }) => {
  const args = direction === "input"
    ? ["-D", "-r", "8000", "-c", "1", "-t", name, "/in.wav", ...raw16, "/out.raw"]
    : ["-D", "-r", "8000", "-c", "1", ...raw16, "/in.wav", "-t", name, "/out.raw"];
  const result = await run(args, direction === "input" ? hex : pcm16, limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("limit exceeded");
});

it("requires a sample rate for signed raw input", async () => {
  const result = await run(["-D", "-t", "s16", "/in.wav", ...raw16, "/out.raw"], pcm16);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("Raw input requires a sample rate");
});

it.each(formats.filter(({ names }) => names[0]!.startsWith("f")))(
  "checks $width-byte floating output size before serialization", async ({ names, hex, width }) => {
    const args = ["-D", "-r", "8000", "-c", "1", ...raw16, "/in.wav", "-t", names[0]!, "/out.raw"];
    const serialize = allMediaAsts().find(format => format.id === `f${width * 8}le`)!.serialize;
    const rejected = await run(args, pcm16, { maxOutputBytes: hex.length / 2 - 1 });
    expect(rejected.exitCode).toBe(1);
    expect(rejected.stderr).toContain("Output byte limit exceeded");
    expect(serialize).not.toHaveBeenCalled();
    expect(await run(args, pcm16, { maxOutputBytes: hex.length / 2 }))
      .toEqual({ exitCode: 0, output: hex, stderr: "" });
  }
);

it.each(["s8", "f32", "f64"])("lets explicit types override %s filename suffixes", async name => {
  expect(await run(["-D", "-r", "8000", "-c", "1", ...raw16, `/in.${name}`,
    ...raw16, `/out.${name}`], pcm16)).toEqual({ exitCode: 0, output: pcm16, stderr: "" });
});
