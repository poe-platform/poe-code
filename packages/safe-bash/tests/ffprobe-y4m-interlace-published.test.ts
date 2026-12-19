import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

for (const [interlace, fieldOrder, interlaced, topFirst] of [
  ["p", "progressive", 0, 0],
  ["t", "tt", 1, 1],
  ["b", "bb", 1, 0],
  ["?", undefined, 0, 0]
] as const) {
  test(`bundled ffprobe reports both I${interlace} Y4M frame flags`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      const input = Buffer.concat([
        Buffer.from(`YUV4MPEG2 W4 H2 F24000:1001 I${interlace} A2:1 C420jpeg\nFRAME\n`),
        Buffer.from("10eb10eb10eb10eb80808080", "hex"),
        Buffer.from("FRAME\n"),
        Buffer.from("eb10eb10eb10eb1080808080", "hex")
      ]);
      await writeFuseFile(fs, "/in.y4m", input);
      const expectedFrames = [0, 1].map(pts => ({
        pts, interlaced_frame: interlaced, top_field_first: topFirst
      }));
      for (const selected of [true, false]) {
        const sections = selected
          ? "-show_entries stream=field_order:frame=pts,interlaced_frame,top_field_first"
          : "-show_streams -show_frames";
        const result = await shell.exec(`ffprobe -v error ${sections} -of json /in.y4m`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const { streams, frames } = JSON.parse(result.stdout);
        assert.equal(streams.length, 1);
        assert.equal(streams[0].field_order, fieldOrder);
        assert.equal(frames.length, 2);
        if (selected) {
          assert.deepEqual(streams, [fieldOrder === undefined ? {} : { field_order: fieldOrder }]);
          assert.deepEqual(frames, expectedFrames);
        } else {
          assert.equal(streams[0].r_frame_rate, "24000/1001");
          assert.equal(streams[0].time_base, "1001/24000");
          assert.equal(streams[0].sample_aspect_ratio, "2:1");
          for (const [index, expected] of expectedFrames.entries()) {
            const frame = frames[index];
            assert.equal(frame.pts, expected.pts);
            assert.equal(frame.interlaced_frame, expected.interlaced_frame);
            assert.equal(frame.top_field_first, expected.top_field_first);
            assert.equal(frame.pts_time, index === 0 ? "0.000000" : "0.041708");
            assert.equal(frame.duration, 1);
            assert.equal(frame.duration_time, "0.041708");
            assert.equal(frame.sample_aspect_ratio, "2:1");
          }
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.y4m")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
