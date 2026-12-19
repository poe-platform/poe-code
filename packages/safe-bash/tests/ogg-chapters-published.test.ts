import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded with @ffmpeg/core 0.12.10 (FFmpeg 7.0.2), using file and pipe:0.
// CHAPTER001=00:00:00.000, CHAPTER001NAME=Act I; pipe duration is unknown.
for (const codec of ["opus", "vorbis"]) for (const chapter of [false, true]) {
  const bytes = readFileSync(new URL(`./fixtures/ogg-chapters/${codec}-${chapter ? "chapter" : "none"}.ogg`, import.meta.url));
  for (const input of ["/a.ogg", "-"]) for (const explicit of [false, true]) {
    test(`bundled ffprobe reports ${codec} chapters=${chapter}, input=${input}, explicit=${explicit}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        if (input !== "-") await writeFuseFile(fs, input, bytes);
        let output = "", diagnostic = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe",
          args: ["-v", "error", "-show_chapters", "-of", "json", ...(explicit ? ["-f", "ogg"] : []), input],
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: (async function* () {
            if (input === "-") for (let at = 0; at < bytes.length; at += 13) yield bytes.subarray(at, at + 13);
          })(),
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        const end = input === "-" ? 0 : codec === "opus" ? 11 : 4;
        assert.equal(result.exitCode, 0, diagnostic);
        assert.equal(diagnostic, "");
        assert.deepEqual(JSON.parse(output), { chapters: chapter ? [{
          id: 1, time_base: "1/1000", start: 0, start_time: "0.000000",
          end, end_time: (end / 1000).toFixed(6), tags: { title: "Act I" }
        }] : [] });
      } finally { await fs.destroy(); }
    });
  }
}
