import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg maps ordinary video with uppercase V", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in.ppm", new TextEncoder().encode("P6\n1 1\n255\nabc"));
    const encode = await shell.exec("ffmpeg -i /in.ppm -c:v png /in.png");
    assert.equal(encode.exitCode, 0, encode.stderr);
    const input = await readFuseFile(fs, "/in.png");
    const copy = await shell.exec("ffmpeg -i /in.png -map 0:V:0 -c copy /out.png");
    assert.equal(copy.exitCode, 0, copy.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out.png"), input);
    const unmatched = await shell.exec("ffmpeg -y -i /in.png -map 0:V:1 -c copy /out.png");
    assert.notEqual(unmatched.exitCode, 0, unmatched.stderr);
    assert.ok(unmatched.stderr.includes("matches no streams"), unmatched.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out.png"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
