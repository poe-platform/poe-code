import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg preserves two 16-bit monochrome Y4M frames", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const frames = [
    Buffer.from("0000ffff0000ffff0000ffff0000ffff", "hex"),
    Buffer.from("ffff0000ffff0000ffff0000ffff0000", "hex"),
  ];
  try {
    await writeFuseFile(fs, "/in.y4m", Buffer.concat([
      Buffer.from("YUV4MPEG2 W4 H2 F24000:1001 Ip A2:1 Cmono16\n"),
      ...frames.flatMap(frame => [Buffer.from("FRAME\n"), frame]),
    ]));
    const probe = await shell.exec("ffprobe -v error -count_frames -show_entries " +
      "stream=width,height,pix_fmt,sample_aspect_ratio,time_base,r_frame_rate,nb_read_frames:" +
      "frame=pts,duration,pix_fmt -of json /in.y4m");
    assert.equal(probe.exitCode, 0, probe.stderr);
    assert.equal(probe.stderr, "");
    const report = JSON.parse(probe.stdout);
    assert.deepEqual(report.streams, [{
      width: 4, height: 2, pix_fmt: "gray16le", sample_aspect_ratio: "2:1",
      time_base: "1001/24000", r_frame_rate: "24000/1001", nb_read_frames: "2",
    }]);
    assert.deepEqual(report.frames, [0, 1].map(pts => ({ pts, duration: 1, pix_fmt: "gray16le" })));

    const copy = await shell.exec("ffmpeg -v error -i /in.y4m -c:v copy -f rawvideo /copy.raw");
    assert.equal(copy.exitCode, 0, copy.stderr);
    assert.equal(copy.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/copy.raw")), Buffer.concat(frames));

    const decode = await shell.exec("ffmpeg -v error -i /in.y4m -fps_mode passthrough -pix_fmt rgba -f rawvideo /rgba.raw");
    assert.equal(decode.exitCode, 0, decode.stderr);
    assert.equal(decode.stderr, "");
    const blackWhite = Buffer.from("000000ffffffffff", "hex");
    const whiteBlack = Buffer.from("ffffffff000000ff", "hex");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/rgba.raw")), Buffer.concat([
      Buffer.alloc(32, blackWhite), Buffer.alloc(32, whiteBlack),
    ]));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
