import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg preserves rational APNG delays, variable timestamps and play counts", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    for (const { frames, rate, filter, plays, delays } of [
      { frames: 6, rate: 7, filter: "null", plays: 0, delays: Array(6).fill([1, 7]) },
      { frames: 18, rate: 7, filter: "null", plays: 3, delays: Array(18).fill([1, 7]) },
      { frames: 3, rate: 4, filter: "null", plays: 3, delays: Array(3).fill([1, 4]) },
      { frames: 3, rate: 4, filter: "setpts=N*(N+1)/2", plays: 0, delays: [[1, 4], [1, 2], [1, 2]] }
    ]) {
      const input = Uint8Array.from({ length: frames * 8 * 6 }, (_, index) => {
        const frame = Math.floor(index / 48), pixel = index % 48;
        return (13 * (pixel % 8) + 29 * Math.floor(pixel / 8) + 37 * frame) % 256;
      });
      await writeFuseFile(fs, "/in", input);
      const result = await shell.exec(`ffmpeg -v info -y -f rawvideo -pixel_format gray -video_size 8x6 -framerate ${rate} -i /in -vf '${filter}' -fps_mode passthrough -c:v apng -pix_fmt gray -plays ${plays} -f apng /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      const bytes = Buffer.from(await readFuseFile(fs, "/out"));
      const actual: number[][] = [];
      let animation: number[] | undefined;
      for (let offset = 8; offset < bytes.length;) {
        const size = bytes.readUInt32BE(offset), type = bytes.toString("ascii", offset + 4, offset + 8);
        if (type === "fcTL") actual.push([bytes.readUInt16BE(offset + 28), bytes.readUInt16BE(offset + 30)]);
        if (type === "acTL") animation = [bytes.readUInt32BE(offset + 8), bytes.readUInt32BE(offset + 12)];
        offset += size + 12;
      }
      assert.deepEqual(actual, delays);
      assert.deepEqual(animation, [frames, plays]);
      assert.equal(bytes.readUInt32BE(16), 8);
      assert.equal(bytes.readUInt32BE(20), 6);
      const decoded = await shell.exec("ffmpeg -v error -y -ignore_loop 1 -i /out -fps_mode passthrough -pix_fmt gray -f rawvideo /decoded");
      assert.equal(decoded.exitCode, 0, decoded.stderr);
      assert.deepEqual(await readFuseFile(fs, "/decoded"), input);
      assert.deepEqual(await readFuseFile(fs, "/in"), input);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
