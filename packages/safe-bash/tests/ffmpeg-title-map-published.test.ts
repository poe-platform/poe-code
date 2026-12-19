import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg selects titled input audio and preserves its packet bytes", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const main = Buffer.from("0100020003000400", "hex");
  const commentary = Buffer.from("0500060007000800", "hex");
  try {
    await writeFuseFile(fs, "/main.pcm", main);
    await writeFuseFile(fs, "/commentary.pcm", commentary);
    const input = await shell.exec("ffmpeg -f s16le -ar 8000 -ac 1 -i /main.pcm -f s16le -ar 8000 -ac 1 -i /commentary.pcm -map 0:a -map 1:a -c copy -metadata:s:a:0 title=main -metadata:s:a:1 title=commentary /in.mkv");
    assert.equal(input.exitCode, 0, input.stderr);
    const selected = await shell.exec("ffmpeg -i /in.mkv -map 0:m:title:commentary -c copy -f s16le /selected.pcm");
    assert.equal(selected.exitCode, 0, selected.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/selected.pcm")), commentary);
    const missing = await shell.exec("ffmpeg -i /in.mkv -map 0:m:title:missing -c copy /missing.mkv");
    assert.notEqual(missing.exitCode, 0);
    assert.ok(missing.stderr.includes("matches no streams"), missing.stderr);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
