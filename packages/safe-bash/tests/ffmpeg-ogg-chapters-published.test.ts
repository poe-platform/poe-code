import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg n7.0.2 (@ffmpeg/core 0.12.10) FFmetadata chapter sections.
// File duration closes the final chapter; a pipe has no known duration.
for (const [codec, fileEnd] of [["opus", 11], ["vorbis", 4]] as const) {
  for (const chapter of [true, false]) {
    const bytes = readFileSync(new URL(`./fixtures/ogg-chapters/${codec}-${chapter ? "chapter" : "none"}.ogg`, import.meta.url));
    for (const input of ["/a.ogg", "-"]) for (const explicit of [false, true]) {
      for (const metadata of [undefined, "0", "-1"]) {
        it(`bundled ffmpeg exports ${codec} chapters=${chapter}, input=${input}, forced=${explicit}, metadata=${metadata}`, async () => {
          const fs = createMemoryFuseFileSystem();
          try {
            if (input !== "-") await writeFuseFile(fs, input, bytes);
            let output = "", diagnostic = "";
            const result = await createFfmpegCommand().execute({
              command: "ffmpeg",
              args: ["-v", "error", ...(explicit ? ["-f", "ogg"] : []), "-i", input,
                ...(metadata === undefined ? [] : ["-map_metadata", metadata]), "-f", "ffmetadata", "-"],
              cwd: "/", env: {}, fs, signal: AbortSignal.timeout(10000),
              stdin: (async function* () {
                if (input === "-") for (let offset = 0; offset < bytes.length; offset += 13)
                  yield bytes.subarray(offset, offset + 13);
              })(),
              stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
              stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
            });
            assert.equal(result.exitCode, 0, diagnostic);
            assert.equal(diagnostic, "");
            const [global, ...chapters] = output.split("[CHAPTER]\n");
            assert.ok(global!.startsWith(";FFMETADATA1\n"));
            assert.deepEqual(chapters, chapter ? [
              `TIMEBASE=1/1000\nSTART=0\nEND=${input === "-" ? 0 : fileEnd}\n` +
              (metadata === "-1" ? "" : "title=Act I\n")
            ] : []);
          } finally { await fs.destroy(); }
        });
      }
    }
  }
}
