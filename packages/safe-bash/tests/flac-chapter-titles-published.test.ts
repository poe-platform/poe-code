import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2 / @ffmpeg/core 0.12.10 results, file and 13-byte stdin chunks.
for (const name of ["repeated-name", "plain"]) {
  const bytes = readFileSync(new URL(`./fixtures/flac-chapter-titles/${name}.flac`, import.meta.url));
  const chapters = name === "repeated-name" ? [
    { id: 1, time_base: "1/1000", start: 1, start_time: "0.001000", end: 4, end_time: "0.004000", tags: { title: "New" } }
  ] : [
    { id: 1, time_base: "1/1000", start: 1, start_time: "0.001000", end: 3, end_time: "0.003000", tags: { title: "One" } },
    { id: 2, time_base: "1/1000", start: 3, start_time: "0.003000", end: 4, end_time: "0.004000", tags: { title: "Two" } }
  ];
  for (const input of ["/a.flac", "-"]) for (const explicit of [false, true]) {
    test(`bundled ffprobe preserves FLAC chapter titles: ${name}, ${input}, explicit=${explicit}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        if (input !== "-") await writeFuseFile(fs, input, bytes);
        let output = "", diagnostic = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe",
          args: ["-v", "error", "-show_chapters", "-of", "json", ...(explicit ? ["-f", "flac"] : []), input],
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: (async function* () {
            if (input === "-") for (let at = 0; at < bytes.length; at += 13) yield bytes.subarray(at, at + 13);
          })(),
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, diagnostic);
        assert.equal(diagnostic, "");
        assert.deepEqual(JSON.parse(output), { chapters });
      } finally { await fs.destroy(); }
    });
  }
}
