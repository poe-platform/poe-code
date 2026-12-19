import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

for (const route of ["file", "forced", "stdin"]) {
  it(`preserves FFmetadata stream dictionaries through ${route}`, async () => {
    const input = new TextEncoder().encode([
      ";FFMETADATA1", "title=Global", "[STREAM]", "title=Track One", "language=fra",
      "TiTle=Replaced", "x\\=key=one\\=two\\;three\\#four\\\\five",
      "[CHAPTER]", "TIMEBASE=1/1000", "START=0", "END=1250", "title=Chapter",
      "[STREAM]", "artist=Track Two", "X\\=key=old", "x\\=KEY=last", ""
    ].join("\n"));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ffmeta", input);
    const args = ["-v", "error", "-show_streams", "-show_format", "-show_chapters", "-of", "json",
      ...(route === "forced" ? ["-f", "ffmetadata"] : []), route === "stdin" ? "-" : "/input.ffmeta"];
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () {
        for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
      })(),
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(diagnostic).toBe("");
    const { streams, format, chapters } = JSON.parse(output);
    expect(streams).toHaveLength(2);
    expect(streams.map(({ index, codec_type, tags }: { index: number; codec_type: string; tags: unknown }) =>
      ({ index, codec_type, tags }))).toEqual([
      { index: 0, codec_type: "data", tags: { language: "fra", TiTle: "Replaced", "x=key": "one=two;three#four\\five" } },
      { index: 1, codec_type: "data", tags: { artist: "Track Two", "x=KEY": "last" } }
    ]);
    expect(format.nb_streams).toBe(2);
    expect(format.tags).toEqual({ title: "Global" });
    expect(chapters).toHaveLength(1);
    expect(chapters[0]).toMatchObject({ start_time: "0.000000", end_time: "1.250000", tags: { title: "Chapter" } });
  });
}
