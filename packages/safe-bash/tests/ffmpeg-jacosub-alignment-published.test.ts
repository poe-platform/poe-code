import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 outputs: combine horizontal and vertical alignment
// in SubRip, and consume the directives without emitting alignment in WebVTT.
test("bundled FFmpeg decodes combined JACOsub alignment and preserves horizontal controls", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    for (const [directive, alignment] of [
      ["JLVT", 7], ["JRVM", 6], ["JCVB", 2], ["JLVM", 4],
      ["JL", 1], ["JR", 3], ["JC", 2], ["jl", 1]
    ] as const) {
      await writeFuseFile(fs, "/in", new TextEncoder().encode(
        `#T 30\n#S 0:00:00.00\n@30 @60 ${directive} First\n@90 @120 ${directive} Last\n`
      ));
      for (const format of ["srt", "webvtt"]) {
        const result = await shell.exec(`ffmpeg -v error -y -f jacosub -i /in -f ${format} /out`);
        const label = `${directive}/${format}`;
        assert.equal(result.exitCode, 0, `${label}: ${result.stderr}`);
        assert.equal(result.stdout, "", label);
        assert.equal(result.stderr, "", label);
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), format === "srt"
          ? `1\n00:00:01,000 --> 00:00:02,000\n{\\an${alignment}}First\n\n2\n00:00:03,000 --> 00:00:04,000\n{\\an${alignment}}Last\n\n`
          : "WEBVTT\n\n00:01.000 --> 00:02.000\nFirst\n\n00:03.000 --> 00:04.000\nLast\n", label);
      }
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
