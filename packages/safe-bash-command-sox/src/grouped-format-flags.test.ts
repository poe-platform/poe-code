import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./grouped-format-flags.json" with { type: "json" };

// Recorded SoX 14.4.2 WAV inputs and every ordered pair of x/B/L/X/N flags.
async function fixture(hex = reference.inputs[0]!.hex) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", Buffer.from(hex, "hex"));
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  const stderr: Uint8Array[] = [], stdout: Uint8Array[] = [];
  const context = {
    command: "sox", args: [], cwd: "/", env: {}, fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext;
  return { context, previous, stderr, stdout };
}

it.each(reference.cases)("matches recorded PCM8 output for $flags", async ({ flags, code, head, data }) => {
  const { context, previous, stderr, stdout } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args: ["in.wav", "-b", "8", flags, "out.wav"] }))
    .toEqual({ exitCode: code });
  const output = Buffer.from(await readFuseFile(context.fs, "/out.wav"));
  expect(stdout).toEqual([]);
  if (code) {
    expect(output).toEqual(Buffer.from(previous));
    expect(Buffer.concat(stderr).toString()).toContain("only one endian option per file is allowed");
  } else {
    expect(stderr).toEqual([]);
    expect(output.subarray(0, 4).toString()).toBe(head);
    const start = output.indexOf("data") + 8;
    expect(output.subarray(start, start + 7).toString("hex")).toBe(data);
  }
});

it.each(reference.inputs)("keeps grouped and separate flags equivalent for $bits-bit files", async ({ bits, hex }) => {
  const { context, stderr } = await fixture(hex);
  for (const { flags, code } of reference.cases) {
    const separate = Array.from(flags.slice(1), flag => `-${flag}`);
    for (const input of [false, true]) {
      const args = input ? [...separate, "in.wav", "out.wav"] : ["in.wav", "-b", String(bits), ...separate, "out.wav"];
      stderr.length = 0;
      // Input reversal is currently unsupported; grouping must retain that diagnostic.
      const result = await createSoxCommand().execute({ ...context, args });
      expect(result, args.join(" ")).toEqual({ exitCode: input ? 1 : code });
      const diagnostic = Buffer.concat(stderr).toString();
      const expected = await readFuseFile(context.fs, "/out.wav");
      stderr.length = 0;
      const grouped = input ? [flags, "in.wav", "out.wav"] : ["in.wav", "-b", String(bits), flags, "out.wav"];
      expect(await createSoxCommand().execute({ ...context, args: grouped }), grouped.join(" ")).toEqual(result);
      expect(Buffer.concat(stderr).toString()).toBe(diagnostic);
      expect(await readFuseFile(context.fs, "/out.wav")).toEqual(expected);
    }
  }
});

it.each([
  ["in.wav", "-BX", "-L", "out.wav"],
  ["in.wav", "-L", "-BX", "out.wav"],
  ["in.wav", "--endian=little", "-BX", "out.wav"],
  ["in.wav", "-BX", "--endian", "little", "out.wav"],
  ["-BL", "in.wav", "out.wav"]
])("rejects conflicting selectors without replacing output: %j", async (...args) => {
  const { context, previous, stderr } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("only one endian option per file is allowed");
  expect(await readFuseFile(context.fs, "/out.wav")).toEqual(previous);
});

it("resets grouped format flags at each file operand", async () => {
  const { context, stderr } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args: ["-L", "in.wav", "-BX", "out.wav"] }))
    .toEqual({ exitCode: 0 });
  const output = Buffer.from(await readFuseFile(context.fs, "/out.wav"));
  expect(output.subarray(0, 4).toString()).toBe("RIFX");
  expect(output.subarray(output.indexOf("data") + 8, output.indexOf("data") + 15).toString("hex"))
    .toBe("48ec3a8165d30f");
  expect(stderr).toEqual([]);
});

it.each(["-BZ", "-XBZ", "--BX", "-BX8"])("rejects unknown switches in %s", async flags => {
  const { context, previous, stderr } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args: ["in.wav", flags, "out.wav"] })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain(`Unknown option ${flags}`);
  expect(await readFuseFile(context.fs, "/out.wav")).toEqual(previous);
});

it.each<Partial<SoxLimits>>([{ maxInputBytes: 50 }, { maxOutputBytes: 50 }])("preserves byte limits: %j", async limits => {
  const { context, previous, stderr } = await fixture();
  expect(await createSoxCommand({ limits }).execute({ ...context, args: ["in.wav", "-BX", "out.wav"] })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain(limits.maxInputBytes ? "EFBIG" : "Output byte limit exceeded");
  expect(await readFuseFile(context.fs, "/out.wav")).toEqual(previous);
});

it("keeps a format operand intact even when it looks like a cluster", async () => {
  const { context, previous, stderr } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args: ["in.wav", "-b", "-BX", "out.wav"] })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("Invalid -b");
  expect(await readFuseFile(context.fs, "/out.wav")).toEqual(previous);
});

it("applies longer clusters once and requires a following file", async () => {
  const { context, stderr } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args: ["in.wav", "-BXXNN", "out.wav"] }))
    .toEqual({ exitCode: 0 });
  const output = Buffer.from(await readFuseFile(context.fs, "/out.wav"));
  expect(output.subarray(0, 4).toString()).toBe("RIFX");
  expect(output.subarray(output.indexOf("data") + 8, output.indexOf("data") + 15).toString("hex"))
    .toBe("84cea318563df0");
  expect(await createSoxCommand().execute({ ...context, args: ["in.wav", "out.wav", "-BX"] }))
    .toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("Format options require a file");
  expect(Buffer.from(await readFuseFile(context.fs, "/out.wav"))).toEqual(output);
});
