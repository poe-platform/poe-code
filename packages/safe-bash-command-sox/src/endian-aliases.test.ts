import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import reference from "./endian-aliases.json" with { type: "json" };

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => vi.clearAllMocks());

const nativeLittleEndian = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;
const aliases = [
  { value: "little", short: "-L" },
  { value: "big", short: "-B" },
  { value: "swap", short: "-x" }
] as const;

async function fixture(input = reference.cases[0]!.input) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", Buffer.from(input, "hex"));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = {
    command: "sox", args: [], cwd: "/", env: {}, fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext;
  return { context, stdout, stderr };
}

it.each(reference.cases)("matches recorded output and next-file scope for $input", async row => {
  const { context, stdout, stderr } = await fixture(row.input);
  const command = createSoxCommand();
  for (const { value, short } of aliases) {
    for (const option of [["--endian", value], [`--endian=${value}`], [short]]) {
      for (const position of ["input", "output"]) {
        const args = position === "input"
          ? [...option, "in.wav", "-b", "16", "out.wav"]
          : ["in.wav", "-b", "16", ...option, "out.wav"];
        expect(await command.execute({ ...context, args }), args.join(" ")).toEqual({ exitCode: 0 });
        const output = Buffer.from(await readFuseFile(context.fs, "/out.wav"));
        const expected = row.output[position === "input" ? "little"
          : value === "swap" && !nativeLittleEndian ? "little" : value];
        expect(output.subarray(0, 4).toString()).toBe(expected.header);
        const data = output.indexOf("data");
        expect(data).toBeGreaterThan(0);
        expect(output.subarray(data + 8).toString("hex")).toBe(expected.data);
      }
    }
  }
  expect(Buffer.from(await readFuseFile(context.fs, "/in.wav")).toString("hex")).toBe(row.input);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
});

it.each(aliases)("applies $value to raw input and resets it for output", async ({ value }) => {
  const { context, stderr } = await fixture();
  const order = value === "swap" ? nativeLittleEndian ? "big" : "little" : value;
  await writeFuseFile(context.fs, "/in.raw", Buffer.from(reference.cases[0]!.output[order].data, "hex"));
  for (const option of [["--endian", value], [`--endian=${value}`]]) {
    expect(await createSoxCommand().execute({ ...context, args: [
      "-r", "8000", "-c", "1", "-b", "16", ...option, "in.raw", "out.wav"
    ] })).toEqual({ exitCode: 0 });
    expect(Buffer.from(await readFuseFile(context.fs, "/out.wav")).toString("hex")).toBe(reference.cases[0]!.input);
  }
  expect(stderr).toEqual([]);
});

it.each(aliases)("checks output limits before encoding $value", async ({ value }) => {
  const { context, stderr } = await fixture();
  const sentinel = Uint8Array.of(1, 2, 3);
  await writeFuseFile(context.fs, "/out.wav", sentinel);
  const args = ["in.wav", "-b", "16", `--endian=${value}`, "out.wav"];
  const size = Buffer.from(reference.cases[0]!.input, "hex").length;
  expect(await createSoxCommand({ limits: { maxOutputBytes: size - 1 } }).execute({ ...context, args }))
    .toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("Output byte limit exceeded");
  expect(encodeWav).not.toHaveBeenCalled();
  expect(await readFuseFile(context.fs, "/out.wav")).toEqual(sentinel);
  expect(await createSoxCommand({ limits: { maxOutputBytes: size } }).execute({ ...context, args }))
    .toEqual({ exitCode: 0 });
  expect(await readFuseFile(context.fs, "/out.wav")).toHaveLength(size);
});

it.each([
  { option: ["--endian", "unknown"], error: "Unsupported endian: unknown" },
  { option: ["--endian=unknown"], error: "Unsupported endian: unknown" },
  { option: ["--endian="], error: "Unsupported endian:" },
  { option: ["--endian"], error: "Missing --endian" }
])("retains validation for $option", async ({ option, error }) => {
  const { context, stderr } = await fixture();
  const sentinel = Uint8Array.of(1, 2, 3);
  await writeFuseFile(context.fs, "/out.wav", sentinel);
  expect(await createSoxCommand().execute({ ...context, args: ["in.wav", "out.wav", ...option] }))
    .toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain(error);
  expect(await readFuseFile(context.fs, "/out.wav")).toEqual(sentinel);
});
