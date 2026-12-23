import { expect, it, onTestFinished, vi } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { audioLimits, createSoxCommand } from "./index.js";
import { inputGlob } from "./input-glob.js";
import { AudioMemory } from "./memory.js";

async function fixture(names: readonly string[]) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const name of names) await writeFuseFile(fs, "/" + name, new Uint8Array());
  const stderr: Uint8Array[] = [];
  const context = {
    args: [], cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { write: vi.fn() },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, context, stderr };
}

it("concatenates digit-class WAV inputs in lexical order with exact PCM output", async () => {
  const { fs, context, stderr } = await fixture([]);
  for (const [name, samples] of [
    ["2.wav", [4000, 4002, -4000, -4002]],
    ["1.wav", [3000, 3002, -3000, -3002]]
  ] as const) {
    await writeFuseFile(fs, "/" + name, encodeWav({ sampleRate: 8000,
      channels: [Float64Array.from(samples, sample => sample / 32768)] }, { bitsPerSample: 16 }));
  }
  const result = await createSoxCommand().execute({ ...context,
    args: ["-D", "[[:digit:]].wav", "-t", "raw", "-e", "signed-integer", "-b", "16", "-L", "out.raw"] });
  expect(result, Buffer.concat(stderr).toString()).toEqual({ exitCode: 0 });
  const expected = Buffer.alloc(16);
  [3000, 3002, -3000, -3002, 4000, 4002, -4000, -4002].forEach((sample, index) => expected.writeInt16LE(sample, index * 2));
  expect(Buffer.from(await readFuseFile(fs, "/out.raw"))).toEqual(expected);
});

// C-locale class membership; non-ASCII letters must not match these classes.
it.each([
  ["alnum", "09AFGZafgz"], ["alpha", "AFGZafgz"], ["blank", "\t "],
  ["cntrl", "\t\n\v\f\r\x7f"], ["digit", "09"],
  ["graph", "!-09:@AFGZ[\\]_`afgz{"], ["lower", "afgz"],
  ["print", " !-09:@AFGZ[\\]_`afgz{"], ["punct", "!-:@[\\]_`{"],
  ["space", "\t\n\v\f\r "], ["upper", "AFGZ"], ["xdigit", "09AFaf"]
])("matches the C-locale %s class", async (name, expected) => {
  const characters = "\t\n\v\f\r !-.09:@AFGZ[\\]_`afgz{\x7fé";
  const { context } = await fixture([...characters].reverse().map(character => character + ".wav"));
  const result = await inputGlob(`[[:${name}:]].wav`, context, audioLimits({}));
  expect(result.names).toEqual([...expected].map(character => "/" + character + ".wav").sort());
});

it.each([
  ["[[:digit:]a-c].wav", ["1", "2", "a", "b"]],
  ["[a-c[:digit:]].wav", ["1", "2", "a", "b"]],
  ["[[:digit:]a].wav", ["1", "2", "a"]],
  ["[[:digit:][:upper:]].wav", ["1", "2", "A"]],
  ["[![:digit:]a-c].wav", ["-", "A", "é"]],
  ["[^[:digit:]a-c].wav", ["-", "A", "é"]],
  ["[-[:digit:]].wav", ["-", "1", "2"]],
  ["[[:digit:]-].wav", ["-", "1", "2"]],
  ["*[[:digit:]]?.wav", ["take1a"]],
  ["[[:unknown:]].wav", []]
] as const)("combines classes and existing glob syntax: %s", async (pattern, expected) => {
  const { context } = await fixture(["2", "1", "b", "a", "A", "-", "é", ".", "take1a"].map(name => name + ".wav"));
  const result = await inputGlob(pattern, context, audioLimits({}));
  expect(result.names).toEqual(expected.length ? expected.map(name => "/" + name + ".wav") : [pattern]);
});

it("keeps escaped class syntax and --no-glob names literal", async () => {
  const { fs, context } = await fixture(["[[:digit:]].wav", "1.wav"]);
  expect((await inputGlob("\\[\\[:digit:]].wav", context, audioLimits({}))).names).toEqual(["/[[:digit:]].wav"]);
  await writeFuseFile(fs, "/[[:digit:]].wav", encodeWav({ sampleRate: 8000,
    channels: [Float64Array.of(0.25)] }, { bitsPerSample: 16 }));
  expect(await createSoxCommand().execute({ ...context,
    args: ["--no-glob", "[[:digit:]].wav", "out.wav"] })).toEqual({ exitCode: 0 });
});

it("charges class matching against work, bytes, memory and file limits", async () => {
  const { context } = await fixture(["2.wav", "1.wav"]);
  const pattern = "[[:digit:]].wav";
  const result = await inputGlob(pattern, context, audioLimits({ limits: { maxFiles: 2 } }));
  expect(result.names).toEqual(["/1.wav", "/2.wav"]);
  for (const [limits, message] of [
    [{ maxFiles: 1 }, "file limit"],
    [{ maxInputBytes: result.bytes - 1 }, "byte limit"],
    [{ maxWorkSamples: result.work - 1 }, "work limit"]
  ] as const) await expect(inputGlob(pattern, context, audioLimits({ limits }))).rejects.toThrow(message);
  const memory = new AudioMemory({ reserve: () => { throw new Error("memory limit"); } });
  await expect(inputGlob(pattern, context, audioLimits({}), memory)).rejects.toThrow("memory limit");
});

it("bounds scanning long named classes before reading audio", async () => {
  const { fs, context } = await fixture(["1.wav"]);
  const open = vi.spyOn(fs, "open");
  const pattern = "[[:" + "a".repeat(4096) + ":]].wav";
  await expect(inputGlob(pattern, context, audioLimits({
    limits: { maxWorkSamples: pattern.length + 100 }
  }))).rejects.toThrow("work limit");
  expect(open).not.toHaveBeenCalled();
});
