import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";

test("bundled ffprobe preserves native AU annotations from files and stdin", async () => {
  // Recorded FFmpeg 7.0.2 AU bytes: title/artist/album/track/genre survive;
  // date, comment and session metadata supplied to the encoder do not.
  const native = Buffer.from("LnNuZAAAAFAAAAAIAAAAAwAAH0AAAAABVGl0bGU9U29uZwpBcnRpc3Q9QWxpY2UKQWxidW09UmVjb3JkClRyYWNrPTIKR2VucmU9Rm9sawAAZP84ASz+cA==", "base64");
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
  try {
    await writeFuseFile(fs, "/native.au", native);
    for (const input of ["/native.au", "pipe:0 < /native.au", "-f au /native.au"]) {
      const result = await shell.exec(`ffprobe -v error -show_streams -show_format -of json ${input}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const report = JSON.parse(result.stdout);
      assert.deepEqual(report.format.tags, {
        title: "Song", artist: "Alice", album: "Record", track: "2", genre: "Folk"
      });
      assert.equal(report.streams[0].codec_name, "pcm_s16be");
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
