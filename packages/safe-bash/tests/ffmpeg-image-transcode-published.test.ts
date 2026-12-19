import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/portable.js";

test("bundled ffmpeg rejects disabled image encoding and preserves stream copy", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands({ features: { videoTranscode: false } }));
  const input = Buffer.concat([Buffer.from("P6\n1 1\n255\n"), Buffer.from([255, 0, 0])]);
  try {
    await writeFuseFile(fs, "/in.ppm", input);
    await writeFuseFile(fs, "/out.bmp", Buffer.from("KEEP"));
    const result = await shell.exec("ffmpeg -y -v error -i /in.ppm /out.bmp");
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stderr, "ffmpeg: Video transcoding is disabled by consumer feature configuration\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/out.bmp")).toString(), "KEEP");
    const copy = await shell.exec("ffmpeg -y -v error -i /in.ppm -c:v copy /out.bmp");
    assert.equal(copy.exitCode, 0, copy.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.bmp")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
