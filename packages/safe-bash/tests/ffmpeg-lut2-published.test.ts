import assert from "node:assert/strict";
import { it } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

it("bundled FFmpeg evaluates quoted lut2 expressions with exact 16-bit output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/a", Uint8Array.from([7, 250, 101, 128, 200, 0, 255, 63]));
    await writeFuseFile(fs, "/b", Uint8Array.from([250, 7, 101, 127, 100, 255, 0, 64]));
    const result = await shell.exec("ffmpeg -v error -f rawvideo -pix_fmt gray -s 4x2 -r 5 -i /a " +
      "-f rawvideo -pix_fmt gray -s 4x2 -r 5 -i /b " +
      "-filter_complex \"[0:v][1:v]lut2=c0='max(x,y)+1':d=16[out]\" " +
      "-map '[out]' -fps_mode passthrough -pix_fmt gray16le -f rawvideo /out");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 16);
    assert.deepEqual(Array.from({ length: 8 }, (_, i) => output.readUInt16LE(i * 2)),
      [251, 251, 102, 129, 201, 256, 256, 65]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
