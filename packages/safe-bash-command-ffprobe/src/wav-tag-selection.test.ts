import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe, formatFfprobeSourceChunks, parseProbeArguments } from "./media.js";

// Recorded FFprobe 7.0.2 WAV INFO selections; the final 200 bytes are silent PCM.
const bytes = Buffer.from("524946462401000057415645666d74201000000001000100401f0000803e0000020010004c49535430000000494e464f494e414d05000000536f6e670000494152540500000042616e6400005874726107000000437573746f6d000064617461c8000000" + "00".repeat(200), "hex");
const cases = [
  { entries: "format_tags=TITLE", tags: { title: "Song" } },
  { entries: "format_tags=xtra", tags: { Xtra: "Custom" } },
  { entries: "format_tags=TiTle", tags: { title: "Song" } },
  { entries: "format_tags=ARTIST", tags: { artist: "Band" } },
  { entries: "format_tags=artist,TITLE", tags: { title: "Song", artist: "Band" } },
  { entries: "format_tags=XTRA", tags: { Xtra: "Custom" } },
  { entries: "format_tags=title,XTRA", tags: { title: "Song", Xtra: "Custom" } },
  { entries: "format_tags=tiTle,artist", tags: { title: "Song", artist: "Band" } },
  { entries: "format_tags=TITLE:format_tags=artist", tags: { title: "Song", artist: "Band" } },
  { entries: "format_tags=missing", tags: {} }
];

for (const { entries, tags } of cases) for (const route of entries === "format_tags=TITLE"
  ? ["explicit", "auto", "pipe", "explicit-pipe"] : ["explicit"]) {
  it(`selects WAV ${entries} without changing tag spelling (${route})`, async () => {
    const pipe = route.endsWith("pipe");
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.wav", bytes);
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand({ limits: {
        maxMemoryBytes: 8 * 1024 * 1024, maxInputBytes: bytes.length, maxOutputBytes: 8192, maxCpuMs: 1000
      } }).execute({
        command: "ffprobe", ...createCommandArguments(["-v", "error", "-show_entries", entries, "-of", "json",
          ...(route.startsWith("explicit") ? ["-f", "wav"] : []), pipe ? "pipe:0" : "/in.wav"]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          if (!pipe) throw new Error("File input must not consume stdin");
          for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, stderr).toBe(0);
      expect(stderr).toBe("");
      expect(JSON.parse(stdout)).toEqual({ format: { tags } });
    } finally { await fs.destroy(); }
  });
}

for (const target of ["/in.wav", "pipe:0"]) for (const explicit of [false, true]) {
  it(`preserves mixed-case selection in the synchronous path: ${target}, explicit=${explicit}`, () => {
    const args = ["-v", "error", "-show_entries", "format_tags=TITLE,xTrA", "-of", "json", ...(explicit ? ["-f", "wav"] : []), target];
    expect(JSON.parse(evalSyncFfprobe(target === "pipe:0" ? bytes : undefined, args, () => bytes)!))
      .toEqual({ format: { tags: { title: "Song", Xtra: "Custom" } } });
  });
}

it("selects retained tag values before reading them and preserves section case sensitivity", async () => {
  let reads = 0;
  const probe = { streams: [], format: {
    filename: "/in.wav", format_name: "wav", tags: {
      Xtra: { kind: "text" as const, *chunks() { reads++; yield "Cus"; yield "tom"; } },
      hidden: { kind: "text" as const, chunks(): Generator<string> { throw new Error("Unselected value was read"); } }
    }
  } };
  let output = "";
  for await (const part of formatFfprobeSourceChunks(probe, {
    printFormat: "json", showEntries: "format_tags=XTRA", showStreams: false, showFormat: false,
    showPackets: false, showFrames: false, showChapters: false, showPrograms: false
  })) output += part;
  expect(JSON.parse(output)).toEqual({ format: { tags: { Xtra: "Custom" } } });
  expect(reads).toBeGreaterThan(0);
  expect(() => parseProbeArguments(["-show_entries", "FORMAT_TAGS=title", "/in.wav"])).toThrow();
});
