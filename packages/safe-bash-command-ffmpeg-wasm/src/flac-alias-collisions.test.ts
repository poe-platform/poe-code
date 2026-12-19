import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand, createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg/FFprobe 7.0.2 results, also verified with @ffmpeg/core 0.12.10.
for (const [name, key, value] of [
  ["TRACKNUMBER-first", "track", "02"], ["TRACKNUMBER-last", "track", "01"],
  ["TRACKNUMBER-duplicate", "track", "01;02"], ["DISCNUMBER-first", "disc", "02"],
  ["ALBUMARTIST-first", "album_artist", "02"], ["DESCRIPTION-first", "comment", "02"]
] as const) {
  const bytes = readFileSync(new URL(`./fixtures/flac-alias-collisions/${name}.flac`, import.meta.url));
  const tags = { [key]: value };
  for (const target of ["/a.flac", "-"]) for (const explicit of [false, true]) {
    it(`bundled FLAC aliases: ${name}, ${target}, forced=${explicit}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        if (target !== "-") await writeFuseFile(fs, target, bytes);
        for (const command of [createFfprobeCommand(), createFfmpegCommand()]) {
          let output = "", diagnostic = "";
          const args = ["-v", "error", ...explicit ? ["-f", "flac"] : [],
            ...command.name === "ffprobe" ? ["-show_entries", "format_tags", "-of", "json", target] : ["-i", target, "-f", "ffmetadata", "-"]];
          const result = await command.execute({ command: command.name, args, cwd: "/", env: {}, fs, signal: AbortSignal.timeout(10000),
            stdin: (async function* () { if (target === "-") for (let at = 0; at < bytes.length; at += 13) yield bytes.subarray(at, at + 13); })(),
            stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
          });
          assert.equal(result.exitCode, 0, diagnostic);
          if (command.name === "ffprobe") {
            assert.equal(output.split(JSON.stringify(key)).length, 2, "one converted tag only");
            assert.deepEqual(JSON.parse(output).format.tags, tags);
          }
          else {
            const lines = output.trim().split("\n");
            assert.equal(lines.shift(), ";FFMETADATA1");
            assert.deepEqual(lines.filter(line => !line.startsWith("encoder=")), [`${key}=${value.replaceAll(";", "\\;")}`]);
          }
        }
      } finally { await fs.destroy(); }
    });
  }
}
