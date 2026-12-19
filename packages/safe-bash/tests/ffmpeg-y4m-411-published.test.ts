import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

for (const [chroma, width, height, horizontal, vertical] of [
  [411, 4, 2, 4, 1], [411, 5, 3, 4, 1],
  [420, 4, 2, 2, 2], [422, 4, 2, 2, 1], [444, 4, 2, 1, 1]
] as const) {
  test(`bundled ffmpeg preserves two ${width}x${height} C${chroma} frames`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    const chromaWidth = Math.ceil(width / horizontal);
    const chromaSize = chromaWidth * Math.ceil(height / vertical);
    // Alternating red/blue chroma rows expose 411 being mistaken for 420.
    // The second frame reverses those rows; odd width requires a rounded-up plane.
    const payloads = [0, 1].map(frame => Buffer.concat([
      Buffer.alloc(width * height, 128),
      Buffer.from(Array.from({ length: chromaSize }, (_, i) => (Math.floor(i / chromaWidth) + frame) % 2 ? 240 : 16)),
      Buffer.from(Array.from({ length: chromaSize }, (_, i) => (Math.floor(i / chromaWidth) + frame) % 2 ? 16 : 240))
    ]));
    const input = Buffer.concat([
      Buffer.from(`YUV4MPEG2 W${width} H${height} F24000:1001 Ip A2:1 C${chroma}\n`),
      ...payloads.flatMap(payload => [Buffer.from("FRAME\n"), payload])
    ]);
    try {
      await writeFuseFile(fs, "/in.y4m", input);
      const probe = await shell.exec("ffprobe -v error -count_frames -show_entries " +
        "stream=width,height,pix_fmt,sample_aspect_ratio,time_base,r_frame_rate,avg_frame_rate,nb_read_frames:" +
        "frame=pts,duration,width,height,pix_fmt,sample_aspect_ratio,interlaced_frame,top_field_first -of json /in.y4m");
      assert.equal(probe.exitCode, 0, probe.stderr);
      assert.equal(probe.stderr, "");
      const { streams, frames } = JSON.parse(probe.stdout);
      const pixFmt = `yuv${chroma}p`;
      assert.deepEqual(streams, [{ width, height, pix_fmt: pixFmt, sample_aspect_ratio: "2:1",
        time_base: "1001/24000", r_frame_rate: "24000/1001", avg_frame_rate: "24000/1001", nb_read_frames: "2" }]);
      assert.deepEqual(frames, [0, 1].map(pts => ({ pts, duration: 1, width, height,
        pix_fmt: pixFmt, sample_aspect_ratio: "2:1", interlaced_frame: 0, top_field_first: 0 })));

      const copy = await shell.exec("ffmpeg -v error -i /in.y4m -c:v copy -f rawvideo /copy.raw");
      assert.equal(copy.exitCode, 0, copy.stderr);
      assert.equal(copy.stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/copy.raw")), Buffer.concat(payloads));

      if (chroma === 411) {
        const decode = await shell.exec("ffmpeg -v error -i /in.y4m -fps_mode passthrough -pix_fmt rgba -f rawvideo /rgba.raw");
        assert.equal(decode.exitCode, 0, decode.stderr);
        assert.equal(decode.stderr, "");
        const rgba = await readFuseFile(fs, "/rgba.raw");
        assert.equal(rgba.length, 2 * width * height * 4);
        for (let frame = 0; frame < 2; frame++) {
          for (let pixel = 0; pixel < width * height; pixel++) {
            const offset = (frame * width * height + pixel) * 4;
            const blue = (Math.floor(pixel / width) + frame) % 2;
            assert.ok(blue ? rgba[offset + 2]! > rgba[offset]! : rgba[offset]! > rgba[offset + 2]!,
              `frame ${frame}, pixel ${pixel}: expected ${blue ? "blue" : "red"}`);
            assert.equal(rgba[offset + 3], 255);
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
