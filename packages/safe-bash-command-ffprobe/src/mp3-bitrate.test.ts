import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

for (const [fixture, bitrate] of [["vbr.mp3", "130667"], ["cbr.mp3", "128000"]]) {
  for (const explicit of [false, true]) for (const filename of ["/input.mp3", "pipe:0"]) {
    it(`reports ${fixture} bitrate with explicit=${explicit} through ${filename}`, async () => {
      const bytes = readFileSync(new URL(`./fixtures/safe-bash-command-audio/${fixture}`, import.meta.url));
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.mp3", bytes);
      let output = "";
      try {
        const result = await createFfprobeCommand().execute({
          command: "ffprobe",
          ...createCommandArguments(["-v", "error", ...(explicit ? ["-f", "mp3"] : []), "-show_streams", "-show_format", "-of", "json", filename]),
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } }
        });
        expect(result.exitCode).toBe(0);
        // FFmpeg n7.0.2 mp3dec.c: Xing bytes * 8 * sample rate / (frames * samples per frame).
        expect(JSON.parse(output).streams[0].bit_rate).toBe(bitrate);
      } finally { await fs.destroy(); }
    });
  }
}
