import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { expect, it, onTestFinished } from "vitest";
import { createSoxiCommand } from "./index.js";

it("uses its pinned SoX dependency to print original annotations and nothing for an unannotated file", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const fields = ["TITLE=First", "Artist=Alice", "TITLE=Second"], tags = Buffer.alloc(8);
  tags.writeUInt32LE(fields.length, 4);
  const comments = Buffer.concat([tags, ...fields.flatMap(field => {
    const text = Buffer.from(field), length = Buffer.alloc(4);
    length.writeUInt32LE(text.length);
    return [length, text];
  })]);
  const header = Buffer.alloc(46);
  header.write("fLaC"); header[7] = 34;
  header.writeBigUInt64BE((8000n << 44n) | (15n << 36n) | 8n, 18);
  header[42] = 132; header.writeUIntBE(comments.length, 43, 3);
  const bytes = Buffer.concat([header, comments]);
  const plain = encodeWav({ sampleRate: 8000, channels: [new Float64Array(8)] });
  await writeFuseFile(fs, "/a.flac", bytes);
  await writeFuseFile(fs, "/plain.wav", plain);
  let stdout = "", stderr = "";
  const context = {
    args: ["-a", "plain.wav", "a.flac", "plain.wav"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async (data: Uint8Array) => { stdout += new TextDecoder().decode(data); } },
    stderr: { write: async (data: Uint8Array) => { stderr += new TextDecoder().decode(data); } }
  } as unknown as CommandContext;
  expect(await createSoxiCommand().execute(context)).toEqual({ exitCode: 0 });
  expect(stdout).toBe("TITLE=First\nArtist=Alice\nTITLE=Second\n");
  expect(stderr).toBe("");
  expect(await readFuseFile(fs, "/a.flac")).toEqual(new Uint8Array(bytes));
  expect(await readFuseFile(fs, "/plain.wav")).toEqual(plain);
  stdout = "";
  expect(await createSoxiCommand({ limits: { maxOutputBytes: 10 } }).execute(context)).toEqual({ exitCode: 1 });
  expect(stdout).toBe("");
  expect(stderr).toBe("soxi: Output byte limit exceeded\n");
});

it("preserves AU annotation spaces in both reports and accounts for every output byte", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const bytes = Buffer.alloc(1640);
  bytes.write(".snd"); bytes.writeUInt32BE(40, 4); bytes.writeUInt32BE(1600, 8);
  bytes.writeUInt32BE(3, 12); bytes.writeUInt32BE(8000, 16); bytes.writeUInt32BE(1, 20);
  bytes.write("  Hello world  ", 24);
  await writeFuseFile(fs, "/clip.au", bytes);
  let stdout = "", stderr = "";
  const context = {
    args: ["-a", "clip.au"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async (data: Uint8Array) => { stdout += new TextDecoder().decode(data); } },
    stderr: { write: async (data: Uint8Array) => { stderr += new TextDecoder().decode(data); } }
  } as unknown as CommandContext;
  expect(await createSoxiCommand({ limits: { maxOutputBytes: 15 } }).execute(context)).toEqual({ exitCode: 1 });
  expect(stdout).toBe("");
  expect(stderr).toBe("soxi: Output byte limit exceeded\n");
  stderr = "";
  expect(await createSoxiCommand({ limits: { maxOutputBytes: 16 } }).execute(context)).toEqual({ exitCode: 0 });
  expect(stdout).toBe("  Hello world  \n");
  expect(stderr).toBe("");
  stdout = "";
  expect(await createSoxiCommand().execute({ ...context, args: ["clip.au"] })).toEqual({ exitCode: 0 });
  expect(stdout).toContain("Comment        : '  Hello world  '\n\n");
  expect(stderr).toBe("");
  expect(await readFuseFile(fs, "/clip.au")).toEqual(new Uint8Array(bytes));
});
