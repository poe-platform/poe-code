import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg selects and copies video ordinal zero", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in.ppm", new TextEncoder().encode("P6\n1 1\n255\nabc"));
    const encode = await shell.exec("ffmpeg -i /in.ppm -c:v:0 png -f image2pipe /encoded.png");
    assert.equal(encode.exitCode, 0, encode.stderr);
    const encoded = await readFuseFile(fs, "/encoded.png");
    assert.equal(Buffer.from(encoded.subarray(0, 8)).toString("hex"), "89504e470d0a1a0a");
    const copy = await shell.exec("ffmpeg -i /encoded.png -codec:v:0 copy /copied.png");
    assert.equal(copy.exitCode, 0, copy.stderr);
    assert.deepEqual(await readFuseFile(fs, "/copied.png"), encoded);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
