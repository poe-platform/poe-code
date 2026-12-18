import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  // Deliberately insert in reverse order; glob-enabled SoX 14.4.2 sorts names.
  for (const [name, sample] of [["b.wav", 0.5], ["a.wav", 0.25], [".hidden.wav", 0.75]] as const)
    await writeFuseFile(fs, "/" + name, encodeWav({ sampleRate: 8, channels: [Float64Array.of(sample)] }, { bitsPerSample: 16 }));
  const stderr: Uint8Array[] = [];
  const context = {
    args: ["*.wav", "out.wav"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { write: vi.fn() },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, context, stderr };
}

it("expands a quoted WAV wildcard in lexical order inside the virtual filesystem", async () => {
  const { fs, context, stderr } = await fixture();
  const result = await createSoxCommand().execute(context);
  expect(result, Buffer.concat(stderr).toString()).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([Float64Array.of(0.25, 0.5)]);
  expect(stderr).toEqual([]);
});

it("keeps an explicit input working", async () => {
  const { fs, context } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args: ["a.wav", "out.wav"] })).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([Float64Array.of(0.25)]);
});

it("uses --no-glob for a literal wildcard filename", async () => {
  const { fs, context } = await fixture();
  await writeFuseFile(fs, "/*.wav", await readFuseFile(fs, "/b.wav"));
  expect(await createSoxCommand().execute({ ...context, args: ["--no-glob", "*.wav", "out.wav"] })).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([Float64Array.of(0.5)]);
});

it("counts matches against maxFiles before reading audio", async () => {
  const { fs, context, stderr } = await fixture();
  const open = vi.spyOn(fs, "open");
  expect(await createSoxCommand({ limits: { maxFiles: 1 } }).execute(context)).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("file limit");
  expect(open).not.toHaveBeenCalled();
  await expect(readFuseFile(fs, "/out.wav")).rejects.toMatchObject({ code: "ENOENT" });
});


it.each(["?.wav", "[a-b].wav", "[!c].wav", "/[ab].wav"])("matches virtual pattern %s", async (pattern) => {
  const { fs, context, stderr } = await fixture();
  const result = await createSoxCommand().execute({ ...context, args: [pattern, "out.wav"] });
  expect(result, Buffer.concat(stderr).toString()).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([Float64Array.of(0.25, 0.5)]);
});

it("expands directory components relative to the virtual cwd", async () => {
  const { fs, context } = await fixture();
  await mkdirFusePath(fs, "/clips");
  for (const name of ["b", "a"]) {
    await mkdirFusePath(fs, "/clips/" + name);
    await writeFuseFile(fs, `/clips/${name}/take.wav`, await readFuseFile(fs, `/${name}.wav`));
  }
  expect(await createSoxCommand().execute({ ...context, cwd: "/clips", args: ["*/take.wav", "/out.wav"] })).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([Float64Array.of(0.25, 0.5)]);
});

it("applies input options to every match and no-glob only to its next file", async () => {
  const { fs, context } = await fixture();
  await writeFuseFile(fs, "/literal*.wav", await readFuseFile(fs, "/b.wav"));
  expect(await createSoxCommand().execute({ ...context, args: ["--no-glob", "literal*.wav", "-v", "0.5", "[ab].wav", "out.wav"] })).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([Float64Array.of(0.5, 0.125, 0.25)]);
});

it("keeps an output wildcard literal", async () => {
  const { fs, context } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args: ["a.wav", "copy*.wav"] })).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/copy*.wav")).channels).toEqual([Float64Array.of(0.25)]);
});

it.each(["missing*.wav", "/etc/*.wav"])("fails on an unmatched virtual pattern %s without output", async (pattern) => {
  const { fs, context, stderr } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args: [pattern, "out.wav"] })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("ENOENT");
  await expect(readFuseFile(fs, "/out.wav")).rejects.toMatchObject({ code: "ENOENT" });
});

it.each([
  { maxInputBytes: 6 }, { maxWorkSamples: 6 }
])("bounds directory traversal before reading audio: %j", async (limits) => {
  const { fs, context } = await fixture();
  const open = vi.spyOn(fs, "open");
  expect(await createSoxCommand({ limits }).execute(context)).toEqual({ exitCode: 1 });
  expect(open).not.toHaveBeenCalled();
  await expect(readFuseFile(fs, "/out.wav")).rejects.toMatchObject({ code: "ENOENT" });
});

it("shares byte and work budgets with audio and effects-file processing", async () => {
  const { fs, context, stderr } = await fixture();
  const bytes = (await readFuseFile(fs, "/a.wav")).length * 2;
  expect(await createSoxCommand({ limits: { maxInputBytes: bytes } }).execute(context)).toEqual({ exitCode: 1 });
  await expect(readFuseFile(fs, "/out.wav")).rejects.toMatchObject({ code: "ENOENT" });
  await writeFuseFile(fs, "/effects.txt", new TextEncoder().encode("reverse\n"));
  expect(await createSoxCommand({ limits: { maxWorkSamples: 50 } }).execute({ ...context, args: ["--effects-file", "effects.txt", "*.wav", "out.wav"] })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("work limit");
  await expect(readFuseFile(fs, "/out.wav")).rejects.toMatchObject({ code: "ENOENT" });
});

it("honors cancellation during directory enumeration and releases the directory", async () => {
  const { fs, context } = await fixture();
  const controller = new AbortController();
  const reason = new Error("cancel glob");
  const original = fs.readdir.bind(fs);
  vi.spyOn(fs, "readdir").mockImplementation(async (...args) => {
    const result = await original(...args);
    controller.abort(reason);
    return result;
  });
  const release = vi.spyOn(fs, "releasedir");
  const open = vi.spyOn(fs, "open");
  await expect(createSoxCommand().execute({ ...context, signal: controller.signal })).rejects.toBe(reason);
  expect(release).toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it.each([".*.wav", "\\.*.wav"])("matches explicitly requested hidden names: %s", async (pattern) => {
  const { fs, context } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args: [pattern, "out.wav"] })).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([Float64Array.of(0.75)]);
});

it("honors an escaped wildcard in the input name", async () => {
  const { fs, context } = await fixture();
  await writeFuseFile(fs, "/*.wav", await readFuseFile(fs, "/a.wav"));
  expect(await createSoxCommand().execute({ ...context, args: ["\\*.wav", "out.wav"] })).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([Float64Array.of(0.25)]);
});
