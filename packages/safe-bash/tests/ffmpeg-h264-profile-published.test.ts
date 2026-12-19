import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled H.264 profiles encode baseline and preserve output on invalid profiles", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in", Buffer.concat([Buffer.alloc(1024, 64), Buffer.alloc(512, 128)]));
    const command = "ffmpeg -v error -y -f rawvideo -pixel_format yuv420p -video_size 32x32 -i /in -c:v libx264";
    const encoded = await shell.exec(command + " -profile:v baseline /out.mp4");
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    const expected = Buffer.from(await readFuseFile(fs, "/out.mp4"));
    const avcC = expected.indexOf("avcC");
    assert.ok(avcC > 0);
    assert.equal(expected[avcC + 5], 66);
    assert.ok(expected[avcC + 6]! & 0x40);
    const invalid = await shell.exec(command + " -profile:v unknown /out.mp4");
    assert.notEqual(invalid.exitCode, 0);
    assert.match(invalid.stderr, /profile/);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.mp4")), expected);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
