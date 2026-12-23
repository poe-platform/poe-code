import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

// Recorded SoX 14.4.2 PCM inputs and diagnostic for every ordered -x/-B/-L pair.
const inputs = [
  { bits: 8, hex: "524946462b00000057415645666d74201000000001000100401f0000401f000001000800646174610700000012375c81a6cbf0" },
  { bits: 16, hex: "524946463200000057415645666d74201000000001000100401f0000803e000002001000646174610e00000012375c81a6cbf0153a5f84a9cef3" },
  { bits: 24, hex: "524946463900000057415645666d74201000000001000100401f0000c05d000003001800646174611500000012375c81a6cbf0153a5f84a9cef3183d6287acd1f6" },
  { bits: 32, hex: "524946464000000057415645666d74201000000001000100401f0000007d000004002000646174611c00000012375c81a6cbf0153a5f84a9cef3183d6287acd1f61b40658aafd4f9" }
];
const selectors = [
  ["-x"], ["-B"], ["-L"],
  ["--endian", "swap"], ["--endian", "big"], ["--endian", "little"],
  ["--endian=swap"], ["--endian=big"], ["--endian=little"]
];

async function fixture(hex = inputs[0]!.hex) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", Buffer.from(hex, "hex"));
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = {
    command: "sox", args: [], cwd: "/", env: {}, fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext;
  return { context, previous, stdout, stderr };
}

it.each(inputs)("rejects every ordered endian pair for $bits-bit output", async ({ bits, hex }) => {
  const { context, previous, stdout, stderr } = await fixture(hex);
  for (const first of ["-x", "-B", "-L"]) {
    for (const second of ["-x", "-B", "-L"]) {
      const args = ["in.wav", "-b", String(bits), first, second, "out.wav"];
      stderr.length = 0;
      expect(await createSoxCommand().execute({ ...context, args }), args.join(" ")).toEqual({ exitCode: 1 });
      expect(Buffer.concat(stderr).toString()).toContain("only one endian option per file is allowed");
      expect(await readFuseFile(context.fs, "/out.wav")).toEqual(previous);
      expect(stdout).toEqual([]);
    }
  }
});

it.each(["input", "output"])("rejects mixed short and long selectors on the same %s file", async position => {
  const { context, previous, stdout, stderr } = await fixture();
  for (const first of selectors) {
    for (const second of selectors) {
      const args = position === "input"
        ? [...first, ...second, "in.wav", "out.wav"]
        : ["in.wav", ...first, ...second, "out.wav"];
      stderr.length = 0;
      expect(await createSoxCommand().execute({ ...context, args }), args.join(" ")).toEqual({ exitCode: 1 });
      expect(Buffer.concat(stderr).toString()).toContain("only one endian option per file is allowed");
      expect(await readFuseFile(context.fs, "/out.wav")).toEqual(previous);
      expect(stdout).toEqual([]);
    }
  }
});

it.each([
  ["-L", "in.wav", "-B", "out.wav"],
  ["--endian", "little", "in.wav", "--endian=big", "out.wav"],
  ["--endian=little", "in.wav", "--endian", "big", "out.wav"]
])("resets endian selection at each file operand: %j", async (...args) => {
  const { context, stdout, stderr } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args })).toEqual({ exitCode: 0 });
  expect(Buffer.from(await readFuseFile(context.fs, "/out.wav")).subarray(0, 4).toString()).toBe("RIFX");
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
});
