import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg imports nonzero Matroska chapter UIDs and preserves chapter tags on stream copy", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/audio.pcm", new Uint8Array(32000));
    const input = await shell.exec("ffmpeg -v error -f s16le -ar 8000 -ac 1 -i /audio.pcm -c copy /input.mkv");
    assert.equal(input.exitCode, 0, input.stderr);
    await writeFuseFile(fs, "/chapters.ffmeta", new TextEncoder().encode(
      ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000000000\nSTART=0\nEND=1000000000\ntitle=Opening KEEP\nartist=Alice\n" +
      "[CHAPTER]\nTIMEBASE=1/1000000000\nSTART=1000000000\nEND=2000000000\ntitle=Closing UPDATED\nartist=Bob\n"
    ));
    const imported = await shell.exec("ffmpeg -v error -i /input.mkv -f ffmetadata -i /chapters.ffmeta -map 0 -map_metadata 0 -map_chapters 1 -c copy /imported.mkv");
    assert.equal(imported.exitCode, 0, imported.stderr);
    const copied = await shell.exec("ffmpeg -v error -i /imported.mkv -map 0 -c copy -metadata:c:1 title='Closing COPIED' /copied.mkv");
    assert.equal(copied.exitCode, 0, copied.stderr);
    for (const [file, title] of [["imported", "Closing UPDATED"], ["copied", "Closing COPIED"]]) {
      const probe = await shell.exec(`ffprobe -v error -show_chapters -of json /${file}.mkv`);
      assert.equal(probe.exitCode, 0, probe.stderr);
      assert.deepEqual(JSON.parse(probe.stdout).chapters, [
        { id: 1, time_base: "1/1000000000", start: 0, start_time: "0.000000", end: 1000000000, end_time: "1.000000",
          tags: { title: "Opening KEEP", ARTIST: "Alice" } },
        { id: 2, time_base: "1/1000000000", start: 1000000000, start_time: "1.000000", end: 2000000000, end_time: "2.000000",
          tags: { title, ARTIST: "Bob" } }
      ]);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
