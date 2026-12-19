import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled FFmpeg omits JACOsub alignment in WebVTT and preserves it in SRT", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    // Recorded FFmpeg 5.1.4 outputs; all four directives share these cue times.
    for (const [directive, alignment] of [["JL", 1], ["JC", 2], ["JR", 3], ["jl", 1]] as const) {
      const input = `#T 30\n#S 0:00:00.00\n@30 @60 ${directive} First\n@90 @120 ${directive} Last\n`;
      await writeFuseFile(fs, "/in", Buffer.from(input));
      for (const [format, expected] of [
        ["webvtt", "WEBVTT\n\n00:01.000 --> 00:02.000\nFirst\n\n00:03.000 --> 00:04.000\nLast\n"],
        ["srt", `1\n00:00:01,000 --> 00:00:02,000\n{\\an${alignment}}First\n\n2\n00:00:03,000 --> 00:00:04,000\n{\\an${alignment}}Last\n\n`]
      ]) {
        const result = await shell.exec(`ffmpeg -v error -y -f jacosub -i /in -f ${format} /out`);
        assert.equal(result.exitCode, 0, `${directive}/${format}: ${result.stderr}`);
        assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), expected, `${directive}/${format}`);
      }
      assert.equal(Buffer.from(await readFuseFile(fs, "/in")).toString(), input);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
