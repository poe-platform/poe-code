import { encodeWav, oggCrc } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { expect, it, onTestFinished } from "vitest";
import { createSoxCommand, type SoxLimits } from "./index.js";

const records = ["TITLE=First", "Artist=Alice", "TITLE=Second", "DESCRIPTION=é😀", "EMPTY=", "bare annotation", "TITLE=Third\nline"];
function comments(fields: string[]): Buffer {
  const count = Buffer.alloc(8);
  count.writeUInt32LE(fields.length, 4);
  return Buffer.concat([count, ...fields.flatMap(field => {
    const bytes = Buffer.from(field), size = Buffer.alloc(4);
    size.writeUInt32LE(bytes.length);
    return [size, bytes];
  })]);
}
function flac(fields: string[]): Uint8Array {
  const info = Buffer.alloc(38);
  info[3] = 34;
  info.writeBigUInt64BE((8000n << 44n) | (15n << 36n) | 8n, 14);
  const tags = comments(fields), header = Buffer.alloc(4);
  header[0] = 132;
  header.writeUIntBE(tags.length, 1, 3);
  return Buffer.concat([Buffer.from("fLaC"), info, header, tags]);
}
function ogg(fields: string[], opus: boolean): Uint8Array {
  const head = Buffer.alloc(opus ? 19 : 30);
  if (opus) { head.write("OpusHead"); head[8] = 1; head[9] = 1; }
  else { head.set([1, ...Buffer.from("vorbis")]); head[11] = 1; head.writeUInt32LE(8000, 12); head[28] = 0x88; head[29] = 1; }
  const tags = Buffer.concat([opus ? Buffer.from("OpusTags") : Buffer.from([3, ...Buffer.from("vorbis")]), comments(fields), ...(opus ? [] : [Buffer.from([1])])]);
  return Buffer.concat([head, tags, Buffer.from([0])].map((packet, index) => {
    const page = Buffer.alloc(28 + packet.length);
    page.write("OggS"); page[5] = index === 0 ? 2 : index === 2 ? 4 : 0;
    page.writeBigUInt64LE(index === 2 ? 8n : 0n, 6);
    page.writeUInt32LE(1, 14); page.writeUInt32LE(index, 18);
    page[26] = 1; page[27] = packet.length; page.set(packet, 28);
    page.writeUInt32LE(oggCrc(page), 22);
    return page;
  }));
}
async function run(bytes: Uint8Array, flags = ["-a"], limits?: Partial<SoxLimits>) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/audio", bytes);
  let stdout = "", stderr = "";
  const result = await createSoxCommand(limits ? { limits } : {}).execute({
    args: ["--i", ...flags, "audio"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async (data: Uint8Array) => { stdout += new TextDecoder().decode(data); } },
    stderr: { write: async (data: Uint8Array) => { stderr += new TextDecoder().decode(data); } }
  } as unknown as CommandContext);
  expect(await readFuseFile(fs, "/audio")).toEqual(new Uint8Array(bytes));
  return { exitCode: result.exitCode, stdout, stderr };
}
// SoX 14.4.2 soxi1(Annotation), flac.c metadata_callback and vorbis.c startread:
// each original comment is printed once, followed by a newline; absent comments print nothing.
it.each(["flac", "vorbis", "opus"])("preserves original %s annotation records", async format => {
  const bytes = format === "flac" ? flac(records) : ogg(records, format === "opus");
  expect(await run(bytes)).toEqual({ exitCode: 0, stderr: "", stdout: records.join("\n") + "\n" });
  expect(await run(bytes, ["-c"])).toEqual({ exitCode: 0, stderr: "", stdout: "1\n" });
});
it.each(["flac", "vorbis", "wav"])("prints nothing for unannotated %s", async format => {
  const bytes = format === "flac" ? flac([]) : format === "vorbis" ? ogg([], false)
    : encodeWav({ sampleRate: 8000, channels: [new Float64Array(8)] });
  expect(await run(bytes)).toEqual({ exitCode: 0, stderr: "", stdout: "" });
});
it("keeps a present empty record distinct from absent annotations", async () => {
  expect(await run(flac([""]))).toEqual({ exitCode: 0, stderr: "", stdout: "\n" });
});
it("bounds annotation output by UTF-8 bytes", async () => {
  const bytes = flac(records), length = Buffer.byteLength(records.join("\n") + "\n");
  expect((await run(bytes, ["-a"], { maxOutputBytes: length })).exitCode).toBe(0);
  expect(await run(bytes, ["-a"], { maxOutputBytes: length - 1 })).toEqual({
    exitCode: 1, stdout: "", stderr: "sox: Output byte limit exceeded\n"
  });
});

it("prints a free-form AU annotation without a normalized tag prefix", async () => {
  const comment = Buffer.from("First\nSecond\0"), bytes = Buffer.alloc(24 + comment.length + 16);
  bytes.write(".snd"); bytes.writeUInt32BE(24 + comment.length, 4); bytes.writeUInt32BE(16, 8);
  bytes.writeUInt32BE(3, 12); bytes.writeUInt32BE(8000, 16); bytes.writeUInt32BE(1, 20);
  bytes.set(comment, 24);
  expect(await run(bytes)).toEqual({ exitCode: 0, stderr: "", stdout: "First\nSecond\n" });
});

function au(annotation: string): Uint8Array {
  const comment = Buffer.from(annotation), offset = 24 + Math.ceil((comment.length + 1) / 8) * 8;
  const bytes = Buffer.alloc(offset + 1600);
  bytes.write(".snd"); bytes.writeUInt32BE(offset, 4); bytes.writeUInt32BE(1600, 8);
  bytes.writeUInt32BE(3, 12); bytes.writeUInt32BE(8000, 16); bytes.writeUInt32BE(1, 20);
  bytes.set(comment, 24);
  return bytes;
}

// Recorded SoX 14.4.2 output: NUL padding and a final newline are not part of the annotation.
it.each([
  ["  Hello world  ", "  Hello world  \n", "Comment        : '  Hello world  '\n\n"],
  ["First\n", "First\n", "Comment        : 'First'\n\n"],
  ["", "", "Sample Encoding: 16-bit Signed Integer PCM\n\n"]
])("preserves AU annotation spacing in %j and its default report", async (annotation, stdout, report) => {
  const bytes = au(annotation);
  expect(await run(bytes)).toEqual({ exitCode: 0, stderr: "", stdout });
  const full = await run(bytes, []);
  expect(full.exitCode).toBe(0);
  expect(full.stderr).toBe("");
  expect(full.stdout.endsWith(report)).toBe(true);
});

it("counts AU trailing spaces in the annotation output limit", async () => {
  const bytes = au("  Hello world  ");
  expect(await run(bytes, ["-a"], { maxOutputBytes: 15 })).toEqual({
    exitCode: 1, stdout: "", stderr: "sox: Output byte limit exceeded\n"
  });
  expect(await run(bytes, ["-a"], { maxOutputBytes: 16 })).toEqual({
    exitCode: 0, stdout: "  Hello world  \n", stderr: ""
  });
});
