import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

for (const chroma of ["444alpha", "444"]) {
  test(`bundled ffmpeg preserves both Y4M C${chroma} frames and their planes`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    const alpha = Buffer.from([0, 255, 0, 255, 0, 255, 0, 255]);
    const luma = [Buffer.from("10eb10eb10eb10eb", "hex"), Buffer.from("eb10eb10eb10eb10", "hex")];
    const payloads = luma.map(y => Buffer.concat([y, Buffer.alloc(16, 128),
      ...(chroma === "444alpha" ? [alpha] : [])]));
    const input = Buffer.concat([
      Buffer.from(`YUV4MPEG2 W4 H2 F24000:1001 Ip A2:1 C${chroma}\n`),
      ...payloads.flatMap(payload => [Buffer.from("FRAME\n"), payload])
    ]);
    try {
      await writeFuseFile(fs, "/in.y4m", input);
      const probe = await shell.exec("ffprobe -v error -count_frames -show_entries " +
        "stream=width,height,pix_fmt,sample_aspect_ratio,display_aspect_ratio,time_base,r_frame_rate,avg_frame_rate,nb_read_frames:" +
        "frame=pts,duration,width,height,pix_fmt,sample_aspect_ratio,interlaced_frame,top_field_first -of json /in.y4m");
      assert.equal(probe.exitCode, 0, probe.stderr);
      assert.equal(probe.stderr, "");
      const report = JSON.parse(probe.stdout);
      const pixFmt = chroma === "444alpha" ? "yuva444p" : "yuv444p";
      assert.deepEqual(report.streams, [{ width: 4, height: 2, pix_fmt: pixFmt,
        sample_aspect_ratio: "2:1", display_aspect_ratio: "4:1", time_base: "1001/24000",
        r_frame_rate: "24000/1001", avg_frame_rate: "24000/1001", nb_read_frames: "2" }]);
      assert.deepEqual(report.frames, [0, 1].map(pts => ({ pts, duration: 1, width: 4, height: 2,
        pix_fmt: pixFmt, sample_aspect_ratio: "2:1", interlaced_frame: 0, top_field_first: 0 })));

      const copy = await shell.exec("ffmpeg -v error -y -i /in.y4m -c:v copy -f rawvideo /copy.raw");
      assert.equal(copy.exitCode, 0, copy.stderr);
      assert.equal(copy.stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/copy.raw")), Buffer.concat(payloads));

      const decode = await shell.exec("ffmpeg -v error -y -i /in.y4m -fps_mode passthrough -pix_fmt rgba -f rawvideo /rgba.raw");
      assert.equal(decode.exitCode, 0, decode.stderr);
      assert.equal(decode.stderr, "");
      const rgba = Buffer.from(luma.flatMap(y => Array.from(y).flatMap((value, pixel) => {
        const color = value === 16 ? 0 : 255;
        return [color, color, color, chroma === "444alpha" ? alpha[pixel]! : 255];
      })));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/rgba.raw")), rgba);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
