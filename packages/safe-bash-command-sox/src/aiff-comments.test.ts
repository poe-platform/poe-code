import { parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { expect, it, onTestFinished, vi } from "vitest";
import { createSoxCommand, type SoxLimits } from "./index.js";

function aiff(chunks: { type: string; texts: string[] }[]): Buffer {
  const comm = Buffer.from("434f4d4d000000120001000000200010400bfa00000000000000", "hex");
  const sound = Buffer.alloc(80);
  sound.write("SSND"); sound.writeUInt32BE(72, 4);
  const metadata = chunks.map(({ type, texts }) => {
    const count = Buffer.alloc(2);
    count.writeUInt16BE(texts.length);
    const data = type === "COMT" ? Buffer.concat([count, ...texts.map(text => {
      const bytes = Buffer.from(text), record = Buffer.alloc(8 + bytes.length + bytes.length % 2);
      record.writeUInt16BE(bytes.length, 6); record.set(bytes, 8);
      return record;
    })]) : Buffer.from(texts[0]!);
    const chunk = Buffer.alloc(8 + data.length + data.length % 2);
    chunk.write(type); chunk.writeUInt32BE(data.length, 4); chunk.set(data, 8);
    return chunk;
  });
  const header = Buffer.alloc(12);
  header.write("FORM"); header.write("AIFF", 8);
  const bytes = Buffer.concat([header, comm, ...metadata, sound]);
  bytes.writeUInt32BE(bytes.length - 8, 4);
  return bytes;
}

async function run(bytes: Uint8Array, flags: string[] = [], limits: Partial<SoxLimits> = {}, denyMetadata = false) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/clip.aiff", bytes);
  let stdout = "", stderr = "";
  const releases: ReturnType<typeof vi.fn>[] = [];
  const reserve = vi.fn((size: number) => {
    if (denyMetadata && size > bytes.length) throw new Error("shared memory exhausted");
    const release = vi.fn(); releases.push(release); return release;
  });
  const result = await createSoxCommand({ limits }).execute({
    args: ["--i", ...flags, "clip.aiff"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(), memoryBudget: { reserve },
    stdout: { write: async (data: Uint8Array) => { stdout += new TextDecoder().decode(data); } },
    stderr: { write: async (data: Uint8Array) => { stderr += new TextDecoder().decode(data); } }
  } as unknown as CommandContext);
  expect(await readFuseFile(fs, "/clip.aiff")).toEqual(new Uint8Array(bytes));
  if (!limits.maxInputBytes) expect(reserve).toHaveBeenCalled();
  for (const release of releases) expect(release).toHaveBeenCalledOnce();
  return { exitCode: result.exitCode, stdout, stderr };
}

// SoX 14.4.2 aiff.c commentChunk concatenates records, then sox_append_comments
// splits literal newlines. Distinct ANNO/COMT chunks remain distinct annotations.
it.each([
  { name: "plain", chunks: [], size: 118, annotations: "", report: "" },
  { name: "ASCII ANNO", chunks: [{ type: "ANNO", texts: ["hello"] }], size: 132,
    annotations: "hello\n", report: "Comment        : 'hello'\n" },
  { name: "COMT records", chunks: [{ type: "COMT", texts: ["first", "second"] }], size: 156,
    annotations: "firstsecond\n", report: "Comment        : 'firstsecond'\n" },
  { name: "literal newline", chunks: [{ type: "COMT", texts: ["first\nsecond"] }], size: 148,
    annotations: "first\nsecond\n", report: "Comments       : \nfirst\nsecond\n" },
  { name: "separate ANNO", chunks: [{ type: "ANNO", texts: ["first"] }, { type: "ANNO", texts: ["second"] }], size: 146,
    annotations: "first\nsecond\n", report: "Comments       : \nfirst\nsecond\n" },
  { name: "separate COMT", chunks: [{ type: "COMT", texts: ["first"] }, { type: "COMT", texts: ["second"] }], size: 166,
    annotations: "first\nsecond\n", report: "Comments       : \nfirst\nsecond\n" }
])("matches native AIFF annotations and default report: $name", async fixture => {
  const bytes = aiff(fixture.chunks);
  expect(await run(bytes, ["-a"])).toEqual({ exitCode: 0, stderr: "", stdout: fixture.annotations });
  expect(await run(bytes)).toEqual({ exitCode: 0, stderr: "", stdout:
    `\nInput File     : 'clip.aiff'\nChannels       : 1\nSample Rate    : 8000\nPrecision      : 16-bit\nDuration       : 00:00:00.00 = 32 samples ~ 0.3 CDDA sectors\nFile Size      : ${fixture.size}\nBit Rate       : ${fixture.size * 2}k\nSample Encoding: 16-bit Signed Integer PCM\n${fixture.report}\n` });
});

it("preserves generic COMT metadata and bounds SoX input, output and shared memory", async () => {
  const bytes = aiff([{ type: "COMT", texts: ["first", "second"] }]);
  expect(parseAudio(bytes).tags).toEqual({ comment: "first\nsecond" });
  expect(await run(bytes, ["-a"], { maxOutputBytes: 12 })).toEqual({ exitCode: 0, stdout: "firstsecond\n", stderr: "" });
  expect(await run(bytes, ["-a"], { maxOutputBytes: 11 })).toEqual({ exitCode: 1, stdout: "", stderr: "sox: Output byte limit exceeded\n" });
  const inputDenied = await run(bytes, ["-a"], { maxInputBytes: bytes.length - 1 });
  expect(inputDenied.exitCode).toBe(1); expect(inputDenied.stdout).toBe("");
  expect(inputDenied.stderr).toContain("EFBIG");
  expect(await run(bytes, ["-a"], {}, true)).toEqual({ exitCode: 1, stdout: "", stderr: "sox: shared memory exhausted\n" });
});
