import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Recorded FFprobe 7.0.2 stream tags, including the original comment key casing.
const fixtures = [
  ["safe-bash-command-audio/tone.ogg", { Comment: "Processed by SoX" }],
  ["ogg-comments/vorbis-TITLE.ogg", { TITLE: "01" }],
  ["ogg-comments/opus-TITLE.ogg", { TITLE: "01" }],
  ["ogg-comments/vorbis-none.ogg", undefined],
  ["ogg-comments/opus-none.ogg", undefined],
  ["ogg-comments/opus-language.ogg", {
    title: "Song0", language: "eng", encoder: "Lavc59.37.100 libopus"
  }]
] as const;

for (const [fixture, tags] of fixtures) {
  const bytes = readFileSync(new URL(`./fixtures/${fixture}`, import.meta.url));
  for (const input of ["/in.ogg", "pipe:0"]) {
    for (const format of [[], ["-f", "ogg"]]) {
      it(`preserves ${fixture} tags via ${input}, explicit=${format.length > 0}`, async () => {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/in.ogg", bytes);
        let output = "", diagnostic = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe",
          ...createCommandArguments([
            "-v", "error", ...format, "-show_streams", "-show_format", "-of", "json", input
          ]),
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            if (input === "pipe:0") {
              for (let offset = 0; offset < bytes.length; offset += 97)
                yield bytes.subarray(offset, offset + 97);
            }
          } },
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, diagnostic).toBe(0);
        const parsed = JSON.parse(output);
        expect(parsed.streams).toHaveLength(1);
        expect(parsed.streams[0].tags).toEqual(tags);
        expect(parsed.format.tags).toBeUndefined();
      });
    }
  }
}
