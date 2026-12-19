import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded @ffmpeg/core 0.12.10 FFprobe: short IDs, declaration order and repeated timestamps.
for (const [fixture, expected] of [
  ["short.flac", [
    { id: 1, time_base: "1/1000", start: 1, start_time: "0.001000", end: 4, end_time: "0.004000", tags: { title: "One" } }
  ]],
  ["plain.flac", [
    { id: 1, time_base: "1/1000", start: 1, start_time: "0.001000", end: 3, end_time: "0.003000", tags: { title: "One" } },
    { id: 2, time_base: "1/1000", start: 3, start_time: "0.003000", end: 4, end_time: "0.004000", tags: { title: "Two" } }
  ]],
  ["unordered.flac", [
    { id: 2, time_base: "1/1000", start: 3, start_time: "0.003000", end: 4, end_time: "0.004000", tags: { title: "Two" } },
    { id: 1, time_base: "1/1000", start: 1, start_time: "0.001000", end: 3, end_time: "0.003000", tags: { title: "One" } }
  ]],
  ["repeated-time.flac", [
    { id: 1, time_base: "1/1000", start: 2, start_time: "0.002000", end: 4, end_time: "0.004000" }
  ]]
] as const) {
  const bytes = readFileSync(new URL(`./fixtures/flac-chapter-ids/${fixture}`, import.meta.url));
  for (const target of ["/a.flac", "-"]) for (const explicit of [false, true]) {
    it(`bundled ffprobe reads ${fixture} chapters: ${target}, forced=${explicit}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        if (target !== "-") await writeFuseFile(fs, target, bytes);
        let output = "", diagnostic = "";
        const result = await createFfprobeCommand().execute({ command: "ffprobe",
          args: ["-v", "error", ...(explicit ? ["-f", "flac"] : []), "-show_chapters", "-of", "json", target],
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
        assert.deepEqual(JSON.parse(output).chapters, expected);
      } finally { await fs.destroy(); }
    });
  }
}
