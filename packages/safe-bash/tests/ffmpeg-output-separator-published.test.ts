import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg writes a dash-prefixed filename and resumes output options", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ffmpegCommands());
  const input = Buffer.from("002000e0004000c0001000f000000000", "hex");
  try {
    await writeFuseFile(fs, "/in.raw", input);
    const result = await shell.exec("ffmpeg -f s16le -ar 8000 -ac 1 -i /in.raw -f s16le -- -out.raw -af volume=0 -f s16le /silent.raw");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/-out.raw")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/silent.raw")), Buffer.alloc(input.length));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
