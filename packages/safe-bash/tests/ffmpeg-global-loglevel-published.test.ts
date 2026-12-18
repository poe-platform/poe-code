import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg applies trailing quiet to both output groups", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ffmpegCommands());
  const input = Buffer.from("002000e0002000e0002000e0002000e0", "hex");
  try {
    await writeFuseFile(fs, "/in.raw", input);
    const result = await shell.exec("ffmpeg -f s16le -ar 8000 -ac 1 -i /in.raw -af volumedetect -f s16le /first.raw -af volumedetect -f s16le /second.raw -loglevel quiet");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/first.raw")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/second.raw")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
