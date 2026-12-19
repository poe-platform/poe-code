import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled FFmpeg preserves the FPS clock when rounding emits no frames", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/input.gray", Uint8Array.from(
      [20, 40, 60, 80, 100, 120, 140, 160, 180].flatMap(value => [value, value, value, value])
    ));
    for (const [framerate, round] of [
      ["24000/1001", "down"], ["30000/1001", "down"],
      ["60000/1001", "near"], ["60000/1001", "down"]
    ]) {
      for (const format of ["framemd5", "framehash", "framecrc"]) {
        const result = await shell.exec(`ffmpeg -v error -f rawvideo -pixel_format gray -video_size 2x2 -framerate ${framerate} -i /input.gray -vf fps=7/3:round=${round}:eof_action=round -fps_mode passthrough -pix_fmt gray -bitexact -f ${format} -`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const lines = result.stdout.trim().split("\n");
        assert.ok(lines.includes("#tb 0: 3/7"), result.stdout);
        assert.deepEqual(lines.filter(line => !line.startsWith("#")), []);
      }
      const pass = await shell.exec(`ffmpeg -v error -f rawvideo -pixel_format gray -video_size 2x2 -framerate ${framerate} -i /input.gray -vf fps=7/3:round=${round}:eof_action=pass -fps_mode passthrough -pix_fmt gray -bitexact -f framemd5 -`);
      assert.equal(pass.exitCode, 0, pass.stderr);
      assert.equal(pass.stderr, "");
      const lines = pass.stdout.trim().split("\n");
      assert.ok(lines.includes("#tb 0: 3/7"), pass.stdout);
      assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line =>
        line.split(",").slice(0, 5).map(field => field.trim())
      ), [["0", "0", "0", "1", "4"]]);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
