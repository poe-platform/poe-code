import { expect, it, onTestFinished } from "vitest";
import { decodePcm, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./null-precision-reference.json" with { type: "json" };

async function fixture(test: typeof reference.cases[number], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [name, hex] of Object.entries(test.files))
    await writeFuseFile(fs, name, Buffer.from(hex, "hex"));
  const stderr: Uint8Array[] = [];
  const context = {
    command: "sox", args: test.args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext;
  return { fs, stderr, context, command: createSoxCommand({ limits }) };
}

it.each(reference.cases)("retains native precision and PCM for $name", async test => {
  const { fs, stderr, context, command } = await fixture(test);
  expect(await command.execute(context)).toEqual({ exitCode: 0 });
  expect(stderr).toEqual([]);
  const bytes = await readFuseFile(fs, "/out.wav");
  const ast = parseAudio(bytes);
  expect(ast.streams[0]).toMatchObject({
    codec: "pcm", sampleRate: test.sampleRate, channels: test.channels,
    bitsPerSample: test.bits, samples: test.frames
  });
  const format = ast.nodes.find(node => node.type === "fmt ")!.fields!;
  expect([1, 65534]).toContain(format.format);
  if (format.format === 65534) expect(format.subformat).toBe(1);
  const data = ast.nodes.find(node => node.type === "data")!.data;
  expect(data).toHaveLength(test.dataBytes);
  if (test.dataHex !== undefined) expect(Buffer.from(data).toString("hex")).toBe(test.dataHex);
  else {
    const pcm = decodePcm(bytes);
    for (const channel of pcm.channels) {
      expect(channel).toHaveLength(test.frames);
      for (const sample of channel) {
        expect(Number.isFinite(sample)).toBe(true);
        expect(Math.abs(sample)).toBeLessThanOrEqual(0.252);
      }
    }
  }
  for (const [name, hex] of Object.entries(test.files))
    expect(Buffer.from(await readFuseFile(fs, name)).toString("hex")).toBe(hex);
});

it("lets output precision override an explicit null-input precision", async () => {
  const test = reference.cases.find(test => test.name === "null-input-b16/default")!;
  const { fs, context, command } = await fixture(test);
  const args = [...test.args];
  args.splice(args.indexOf("/out.wav"), 0, "-b", "32");
  expect(await command.execute({ ...context, args })).toEqual({ exitCode: 0 });
  const ast = parseAudio(await readFuseFile(fs, "/out.wav"));
  expect(ast.streams[0]!.bitsPerSample).toBe(32);
  expect(Buffer.from(ast.nodes.find(node => node.type === "data")!.data).toString("hex"))
    .toBe(reference.cases.find(test => test.name === "tone/32")!.dataHex);
});

for (const { limits, error } of [
  { limits: { maxSamples: 1 }, error: "Audio sample limit exceeded" },
  { limits: { maxWorkSamples: 1 }, error: "Audio work limit exceeded" },
  { limits: { maxOutputBytes: 1 }, error: "Output byte limit exceeded" }
]) {
  it.each(reference.cases)(`preserves existing output on ${error}: $name`, async test => {
    const { fs, stderr, context, command } = await fixture(test, limits);
    const sentinel = Uint8Array.of(1, 2, 3);
    await writeFuseFile(fs, "/out.wav", sentinel);
    expect(await command.execute(context)).toEqual({ exitCode: 1 });
    expect(Buffer.concat(stderr).toString()).toContain(error);
    expect(await readFuseFile(fs, "/out.wav")).toEqual(sentinel);
  });
}
