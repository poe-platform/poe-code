import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFmpeg n7.0.2 / @ffmpeg/core 0.12.10 behavior: zero-length Vorbis
// values are omitted before name mapping; nonempty values retain embedded '='.
const cases: { name: string; tags: Record<string, string> }[] = [
  { name: "none.flac", tags: {} },
  { name: "TITLE-empty.flac", tags: {} },
  { name: "TRACKNUMBER-empty.flac", tags: {} },
  { name: "lyrics.flac", tags: { LYRICS: "élève=月" } },
  // TITLE, ARTIST, ALBUMARTIST, TRACKNUMBER, DISCNUMBER and DESCRIPTION are empty.
  { name: "empty-fields.flac", tags: { LYRICS: "élève=月" } },
  { name: "opus-TITLE-empty.ogg", tags: {} },
  { name: "vorbis-ARTIST-empty.ogg", tags: {} }
];

for (const { name, tags } of cases) for (const stdin of [false, true]) for (const explicit of [false, true]) {
  it(`bundled commands omit empty Vorbis comments: ${name}, stdin=${stdin}, explicit=${explicit}`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/empty-vorbis-comments/${name}`, import.meta.url));
    const format = name.endsWith(".flac") ? "flac" : "ogg", input = stdin ? "-" : `/${name}`;
    const fs = createMemoryFuseFileSystem();
    try {
      if (!stdin) await writeFuseFile(fs, input, bytes);
      const commands = format === "flac" ? [createFfprobeCommand(), createFfmpegCommand()] : [createFfprobeCommand()];
      for (const command of commands) {
        let output = "", diagnostic = "";
        const args = ["-v", "error", ...(explicit ? ["-f", format] : []),
          ...(command.name === "ffprobe"
            ? ["-show_entries", format === "flac" ? "format_tags" : "stream_tags", "-of", "json", input]
            : ["-i", input, "-f", "ffmetadata", "-"])];
        const result = await command.execute({ command: command.name, args, cwd: "/", env: {}, fs,
          signal: AbortSignal.timeout(10000),
          stdin: (async function* () {
            if (stdin) for (let at = 0; at < bytes.length; at += 13) yield bytes.subarray(at, at + 13);
          })(),
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, diagnostic);
        if (command.name === "ffprobe") {
          const parsed = JSON.parse(output);
          if (format === "ogg") assert.equal(parsed.streams.length, 1);
          const actual = format === "flac" ? parsed.format.tags : parsed.streams[0].tags;
          assert.deepEqual(actual ?? {}, tags);
        } else {
          const [header, ...lines] = output.trim().split("\n");
          assert.equal(header, ";FFMETADATA1");
          assert.deepEqual(lines.filter(line => !line.startsWith("encoder=")),
            Object.entries(tags).map(([key, value]) => `${key}=${value.replaceAll("=", "\\=")}`));
        }
      }
    } finally { await fs.destroy(); }
  });
}
