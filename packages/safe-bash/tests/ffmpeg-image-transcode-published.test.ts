import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg encodes images and preserves stream copy", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const input = Buffer.concat([Buffer.from("P6\n1 1\n255\n"), Buffer.from([255, 0, 0])]);
  try {
    await writeFuseFile(fs, "/in.ppm", input);
    await writeFuseFile(fs, "/out.bmp", Buffer.from("KEEP"));
    const result = await shell.exec("ffmpeg -y -v error -i /in.ppm /out.bmp");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const bmp = Buffer.from(await readFuseFile(fs, "/out.bmp"));
    assert.equal(bmp.subarray(0, 2).toString(), "BM");
    assert.deepEqual(bmp.subarray(bmp.readUInt32LE(10), bmp.readUInt32LE(10) + 3), Buffer.from([0, 0, 255]));
    const copy = await shell.exec("ffmpeg -y -v error -i /in.ppm -c:v copy /out.bmp");
    assert.equal(copy.exitCode, 0, copy.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.bmp")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
