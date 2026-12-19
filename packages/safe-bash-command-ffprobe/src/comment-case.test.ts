import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Recorded with @ffmpeg/core 0.12.10 FFprobe on files and pipe:0, with and without -f.
const fixtures = [
  ["TITLE-mixed.flac", { title: "01;02" }],
  ["TITLE-last.flac", { TITLE: "02;01" }],
  ["ARTIST-mixed.flac", { artist: "01;02" }],
  ["ARTIST-last.flac", { ARTIST: "02;01" }],
  ["TITLE-duplicate.flac", { TITLE: "01;02" }],
  ["opus-TITLE-mixed.ogg", { title: "01;02" }],
  ["vorbis-ARTIST-mixed.ogg", { artist: "01;02" }]
] as const;

for (const [fixture, tags] of fixtures) {
  const bytes = readFileSync(new URL(`./fixtures/comment-case/${fixture}`, import.meta.url));
  const format = fixture.endsWith(".flac") ? "flac" : "ogg";
  for (const input of ["/input", "-"]) for (const explicit of [false, true]) {
    it(`combines ${fixture} comment keys via ${input}, explicit=${explicit}`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input", bytes);
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments([
          "-v", "error", ...(explicit ? ["-f", format] : []),
          "-show_entries", format === "flac" ? "format_tags" : "stream_tags", "-of", "json", input
        ]), cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
        } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      const parsed = JSON.parse(output);
      expect(format === "flac" ? parsed.format.tags : parsed.streams[0].tags).toEqual(tags);
    });
  }
}
