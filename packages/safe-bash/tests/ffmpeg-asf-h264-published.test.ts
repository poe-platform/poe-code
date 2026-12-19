import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-asf-h264.json" with { type: "json" };

for (const format of ["", "-f asf"]) {
  test(`bundled FFmpeg decodes ${format ? "explicit" : "detected"} ASF H.264 to recorded pixels`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    await writeFuseFile(fs, "/in", Buffer.from(fixture.asfHex, "hex"));
    for (const [pixelFormat, expected] of [["rgb24", fixture.rgb24Hex], ["yuv420p", fixture.yuv420pHex]]) {
      const result = await shell.exec(`ffmpeg -v error -y ${format} -i /in -pix_fmt ${pixelFormat} -fps_mode passthrough -f rawvideo /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), expected);
    }
  });
}

test("bundled FFmpeg preserves ASF H.264 pixels when copying to MP4", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/in", Buffer.from(fixture.asfHex, "hex"));
  const copied = await shell.exec("ffmpeg -v error -f asf -i /in -c:v copy -f mp4 /copied.mp4");
  assert.equal(copied.exitCode, 0, copied.stderr);
  assert.equal(copied.stderr, "");
  const output = Buffer.from(await readFuseFile(fs, "/copied.mp4"));
  const config = output.indexOf("avcC");
  assert.ok(config >= 4);
  const size = output.readUInt32BE(config - 4);
  assert.equal(output.subarray(config + 4, config - 4 + size).toString("hex"), fixture.avcCHex);
  for (const [pixelFormat, expected] of [["rgb24", fixture.rgb24Hex], ["yuv420p", fixture.yuv420pHex]]) {
    const decoded = await shell.exec(`ffmpeg -v error -y -i /copied.mp4 -pix_fmt ${pixelFormat} -fps_mode passthrough -f rawvideo /out`);
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.equal(decoded.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), expected);
  }
  assert.equal(Buffer.from(await readFuseFile(fs, "/in")).toString("hex"), fixture.asfHex);
});
