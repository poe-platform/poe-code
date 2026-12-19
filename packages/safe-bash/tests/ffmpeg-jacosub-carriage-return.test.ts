import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled FFmpeg preserves JACOsub cue carriage returns without changing SRT separators", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    // Recorded FFmpeg 5.1.4 outputs: CR belongs to the cue, LF ends the input line.
    for (const ending of ["\n", "\r\n"]) {
      const input = Buffer.from(["#T 30", "#S 0:00:00.00", "@30 @60 JL First", "@90 @120 JL Last", ""].join(ending));
      const expected = Buffer.from(
        `1\n00:00:01,000 --> 00:00:02,000\n{\\an1}First${ending}\n` +
        `2\n00:00:03,000 --> 00:00:04,000\n{\\an1}Last${ending}\n`
      );
      await writeFuseFile(fs, "/in", input);
      const result = await shell.exec("ffmpeg -v error -y -f jacosub -i /in -f srt /out");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected, JSON.stringify(ending));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
