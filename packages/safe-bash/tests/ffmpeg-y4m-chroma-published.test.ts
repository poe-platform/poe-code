import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

for (const [chroma, location] of [
  ["420", "center"], ["420jpeg", "center"], ["420mpeg2", "left"], ["420paldv", "topleft"]
] as const) {
  test(`bundled ffmpeg preserves Y4M C${chroma} chroma placement and pixels`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    const frames = [
      Buffer.from("10eb10eb10eb10eb80808080", "hex"),
      Buffer.from("eb10eb10eb10eb1080808080", "hex")
    ];
    const input = Buffer.concat([
      Buffer.from(`YUV4MPEG2 W4 H2 F24000:1001 Ip A2:1 C${chroma}\n`),
      ...frames.flatMap(frame => [Buffer.from("FRAME\n"), frame])
    ]);
    try {
      await writeFuseFile(fs, "/in.y4m", input);
      const expected = {
        width: 4, height: 2, pix_fmt: "yuv420p", sample_aspect_ratio: "2:1",
        display_aspect_ratio: "4:1", time_base: "1001/24000",
        r_frame_rate: "24000/1001", avg_frame_rate: "24000/1001",
        chroma_location: location, field_order: "progressive", nb_read_frames: "2"
      };
      for (const selected of [true, false]) {
        const options = selected
          ? `-show_entries stream=${Object.keys(expected).join(",")},color_range:frame=pts,duration,width,height,pix_fmt,sample_aspect_ratio,interlaced_frame,top_field_first`
          : "-show_streams";
        const probe = await shell.exec(`ffprobe -v error -count_frames ${options} -of json /in.y4m`);
        assert.equal(probe.exitCode, 0, probe.stderr);
        assert.equal(probe.stderr, "");
        const report = JSON.parse(probe.stdout);
        assert.equal(report.streams.length, 1);
        if (selected) {
          assert.deepEqual(report.streams, [expected]);
          assert.deepEqual(report.frames, [0, 1].map(pts => ({
            pts, duration: 1, width: 4, height: 2, pix_fmt: "yuv420p",
            sample_aspect_ratio: "2:1", interlaced_frame: 0, top_field_first: 0
          })));
        } else {
          for (const [key, value] of Object.entries(expected)) assert.equal(report.streams[0][key], value, key);
        }
      }

      const copy = await shell.exec("ffmpeg -v error -y -i /in.y4m -c:v copy -f rawvideo /copy.raw");
      assert.equal(copy.exitCode, 0, copy.stderr);
      assert.equal(copy.stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/copy.raw")), Buffer.concat(frames));

      const decode = await shell.exec("ffmpeg -v error -y -i /in.y4m -fps_mode passthrough -pix_fmt rgba -f rawvideo /rgba.raw");
      assert.equal(decode.exitCode, 0, decode.stderr);
      assert.equal(decode.stderr, "");
      // Recorded upstream 4:2:0 conversion: black=0, white=253, alpha=255.
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/rgba.raw")), Buffer.concat([
        Buffer.alloc(32, Buffer.from("000000fffdfdfdff", "hex")),
        Buffer.alloc(32, Buffer.from("fdfdfdff000000ff", "hex"))
      ]));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.y4m")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
