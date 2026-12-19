import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2: OGM chapter comments become chapters, never ordinary tags.
for (const fixture of ["none.flac", "chapter.flac", "opus-chapter.ogg", "vorbis-chapter.ogg"]) {
  const bytes = readFileSync(new URL(`./fixtures/ffprobe-chapter-tags/${fixture}`, import.meta.url));
  const format = fixture.endsWith(".flac") ? "flac" : "ogg";
  for (const target of [`/a.${format}`, "-"]) for (const explicit of [false, true]) {
    it(`bundled ffprobe consumes chapter markers in ${fixture}: ${target}, forced=${explicit}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        if (target !== "-") await writeFuseFile(fs, target, bytes);
        const command = createFfprobeCommand();
        // Test the tag-only path separately; requesting chapters must retain their records.
        for (const entries of [format === "flac" ? "format_tags" : "stream_tags", "chapter=id,start_time:chapter_tags=title"]) {
          let output = "", diagnostic = "";
          const result = await command.execute({ command: "ffprobe",
            args: ["-v", "error", ...(explicit ? ["-f", format] : []), "-show_entries", entries, "-of", "json", target],
            cwd: "/", env: {}, fs, signal: AbortSignal.timeout(10000),
            stdin: (async function* () {
              if (target === "-") for (let offset = 0; offset < bytes.length; offset += 13)
                yield bytes.subarray(offset, offset + 13);
            })(),
            stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
          });
          assert.equal(result.exitCode, 0, diagnostic);
          assert.equal(diagnostic, "");
          const parsed = JSON.parse(output);
          if (entries === "format_tags") assert.deepEqual(parsed.format, {});
          else if (entries === "stream_tags") assert.deepEqual(parsed.streams, [{}]);
          else assert.deepEqual(parsed.chapters, fixture === "none.flac" ? [] : [
            { id: 1, start_time: "0.000000", tags: { title: "Act I" } }
          ]);
        }
      } finally { await fs.destroy(); }
    });
  }
}
