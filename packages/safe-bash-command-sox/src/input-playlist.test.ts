import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

async function fixture(text = "a.wav\nb.wav\n") {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const a = encodeWav({ sampleRate: 8, channels: [Float64Array.of(0.25)] }, { bitsPerSample: 16 });
  const b = encodeWav({ sampleRate: 8, channels: [Float64Array.of(0.5)] }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/a.wav", a);
  await writeFuseFile(fs, "/b.wav", b);
  await writeFuseFile(fs, "/list.m3u", new TextEncoder().encode(text));
  const sentinel = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", sentinel);
  const stderr: Uint8Array[] = [], stdout: Uint8Array[] = [];
  const stdin = vi.fn(async function* () { yield a; });
  const budget = vi.fn();
  const context = {
    args: ["list.m3u", "out.wav"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, inputBudget: { check: budget },
    stdin: { [Symbol.asyncIterator]: stdin },
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, context, a, b, sentinel, stdout, stderr, stdin, budget };
}

// SoX 14.4.2 sox.c:2671-2675 expands playlist inputs before audio decoding.
it("concatenates the two mono 8 Hz PCM16 frames listed in an M3U", async () => {
  const { fs, context, a, b, stdout, stderr, stdin, budget } = await fixture();
  expect(await createSoxCommand().execute(context), Buffer.concat(stderr).toString()).toEqual({ exitCode: 0 });
  const output = await readFuseFile(fs, "/out.wav");
  expect(parseAudio(output).streams[0]).toMatchObject({ sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 2 });
  expect(decodePcm(output).channels).toEqual([Float64Array.of(0.25, 0.5)]);
  expect(budget).toHaveBeenLastCalledWith(a.length + b.length + 12);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
  expect(stdin).not.toHaveBeenCalled();
});

it("keeps direct WAV concatenation working", async () => {
  const { fs, context, stderr } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args: ["a.wav", "b.wav", "out.wav"] }), Buffer.concat(stderr).toString()).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([Float64Array.of(0.25, 0.5)]);
});

it("converts PLS inputs with whitespace and signed indices", async () => {
  const { fs, context, a, b, stderr, budget } = await fixture("list.pls\n");
  const list = "[playlist]\nFile 1=a.wav\nFile+2=b.wav\nFile\t3=a.wav\nFile4 =missing.wav\n";
  await writeFuseFile(fs, "/list.pls", new TextEncoder().encode(list));
  expect(await createSoxCommand().execute(context), Buffer.concat(stderr).toString()).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([Float64Array.of(0.25, 0.5, 0.25)]);
  expect(budget).toHaveBeenLastCalledWith(9 + list.length + 2 * a.length + b.length);
});

it("resolves nested lists from their directories, skips comments, preserves order and input volume", async () => {
  const { fs, context, stderr } = await fixture();
  await mkdirFusePath(fs, "/lists");
  await writeFuseFile(fs, "/lists/outer.m3u", new TextEncoder().encode("#EXTM3U\r\n\r\ninner.m3u\r\n../a.wav\ninner.m3u\n"));
  await writeFuseFile(fs, "/lists/inner.m3u", new TextEncoder().encode("../b.wav\n"));
  expect(await createSoxCommand().execute({ ...context, args: ["-v", "0.5", "lists/outer.m3u", "out.wav"] }), Buffer.concat(stderr).toString()).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([Float64Array.of(0.25, 0.125, 0.25)]);
});

it.each([
  { text: "empty.m3u\na.wav\n", samples: [0.25] },
  { text: "a.wav\nempty.m3u\nb.wav\nempty.m3u\n", samples: [0.25, 0.5] }
])("continues a parent playlist after an empty nested list: $text", async ({ text, samples }) => {
  const { fs, context, stderr } = await fixture(text);
  const empty = "#EXTM3U\n# empty\n";
  await writeFuseFile(fs, "/empty.m3u", new TextEncoder().encode(empty));
  expect(await createSoxCommand().execute(context), Buffer.concat(stderr).toString()).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([Float64Array.from(samples)]);
  expect(stderr).toEqual([]);
});

it.each([
  ["list.m3u", "a.wav", "out.wav"],
  ["a.wav", "list.m3u", "out.wav"]
])("accepts empty playlists alongside other audio inputs: %j", async (...args) => {
  const { fs, context, stderr } = await fixture("#EXTM3U\n# empty\n");
  expect(await createSoxCommand().execute({ ...context, args }), Buffer.concat(stderr).toString()).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([Float64Array.of(0.25)]);
});

it("rejects a parent containing only an empty nested playlist without replacing output", async () => {
  const { fs, context, sentinel, stderr } = await fixture("empty.m3u\n");
  await writeFuseFile(fs, "/empty.m3u", new TextEncoder().encode("#EXTM3U\n# empty\n"));
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("Empty playlist");
  expect(await readFuseFile(fs, "/out.wav")).toEqual(sentinel);
});

it.each([
  { text: "a.wav\nb.wav\n", limits: { maxFiles: 2 }, error: "file limit" },
  { text: "a.wav\nb.wav\n", limits: { maxInputBytes: 103 }, error: "EFBIG" },
  { text: "#".repeat(65537), limits: {}, error: "EFBIG" },
  { text: "#".repeat(20), limits: { maxWorkSamples: 19 }, error: "EFBIG" },
  { text: "./list.m3u\n", limits: {}, error: "Recursive playlist" },
  { text: "# empty\n", limits: {}, error: "Empty playlist" },
  { text: "https://example.com/a.wav\n", limits: {}, error: "local virtual files" },
  { text: "file:///etc/passwd\n", limits: {}, error: "local virtual files" },
  { text: "/etc/passwd\n", limits: {}, error: "ENOENT" },
  { text: "-\n", limits: {}, error: "ENOENT" }
])("rejects $error without replacing output", async ({ text, limits, error }) => {
  const { fs, context, sentinel, stderr, stdin } = await fixture(text);
  expect(await createSoxCommand({ limits }).execute(context)).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain(error);
  expect(await readFuseFile(fs, "/out.wav")).toEqual(sentinel);
  expect(stdin).not.toHaveBeenCalled();
});

it("shares file limits with comment and effects inputs", async () => {
  const { fs, context } = await fixture();
  await writeFuseFile(fs, "/extra.txt", new TextEncoder().encode("reverse\n"));
  for (const option of ["--comment-file", "--effects-file"]) {
    expect(await createSoxCommand({ limits: { maxFiles: 3 } }).execute({
      ...context, args: ["list.m3u", option, "extra.txt", "out.wav"]
    })).toEqual({ exitCode: 1 });
  }
});

it("preserves cancellation during playlist admission", async () => {
  const { context, budget } = await fixture();
  const controller = new AbortController(), reason = new Error("cancel playlist");
  budget.mockImplementationOnce(() => controller.abort(reason));
  await expect(createSoxCommand().execute({ ...context, signal: controller.signal })).rejects.toBe(reason);
});

it("admits exact aggregate input bytes and counts audio work after playlist scanning", async () => {
  const { fs, context, a, b, sentinel } = await fixture();
  expect(await createSoxCommand({ limits: { maxFiles: 3, maxInputBytes: a.length + b.length + 12 } }).execute(context)).toEqual({ exitCode: 0 });
  await writeFuseFile(fs, "/out.wav", sentinel);
  expect(await createSoxCommand({ limits: { maxWorkSamples: 14 } }).execute(context)).toEqual({ exitCode: 1 });
  expect(await readFuseFile(fs, "/out.wav")).toEqual(sentinel);
});

it("rejects indirect cycles and bounds acyclic nesting independently of maxFiles", async () => {
  const { fs, context, sentinel, stderr } = await fixture("next.m3u\n");
  await writeFuseFile(fs, "/next.m3u", new TextEncoder().encode("./list.m3u\n"));
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("Recursive playlist");
  stderr.length = 0;
  for (let i = 0; i < 65; i++) {
    await writeFuseFile(fs, `/${i}.m3u`, new TextEncoder().encode(i === 64 ? "a.wav\n" : `${i + 1}.m3u\n`));
  }
  expect(await createSoxCommand({ limits: { maxFiles: 100 } }).execute({ ...context, args: ["0.m3u", "out.wav"] })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("Playlist nesting limit");
  expect(await readFuseFile(fs, "/out.wav")).toEqual(sentinel);
});
