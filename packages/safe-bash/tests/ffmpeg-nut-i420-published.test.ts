import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/nut-i420.json" with { type: "json" };

// FFmpeg 5.1.4 WASM: two 16x16 I420 frames at 25 fps and independently
// decoded YUV bytes. FFmpeg 7.0.2: red 16x16 I420 at 4 fps for 0.5 seconds.
for (const [name, bytes, rate] of [
  ["25 fps", fixture.nut25, "25/1"],
  ["4 fps", fixture.nut4, "4/1"]
] as const) {
  test(`bundled FFprobe identifies NUT I420 at ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    await writeFuseFile(fs, "/in", Buffer.from(bytes, "base64"));
    const result = await shell.exec("ffprobe -v error -f nut -show_entries stream=codec_name,codec_type,codec_tag_string,pix_fmt,width,height,r_frame_rate -of json /in");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout).streams, [{
      codec_name: "rawvideo", codec_type: "video", codec_tag_string: "I420",
      pix_fmt: "yuv420p", width: 16, height: 16, r_frame_rate: rate
    }]);
  });
}

for (const format of ["nut", "y4m"]) {
  test(`bundled FFmpeg preserves both I420 frames from ${format}`, async t => {
    const expected = Buffer.from(fixture.yuv420p, "base64");
    assert.equal(expected.length, 768);
    const input = format === "nut" ? Buffer.from(fixture.nut25, "base64") : Buffer.concat([
      Buffer.from("YUV4MPEG2 W16 H16 F25:1 Ip A0:0 C420jpeg\nFRAME\n"),
      expected.subarray(0, 384), Buffer.from("FRAME\n"), expected.subarray(384)
    ]);
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    await writeFuseFile(fs, "/in", input);
    const result = await shell.exec("ffmpeg -v error -i /in -pix_fmt yuv420p -f rawvideo /out");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
  });
}
