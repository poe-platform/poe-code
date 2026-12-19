import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffprobe reports APNG frame durations without packet aliases", async () => {
  // Independently packed APNG: 4x2 red canvas, green left patch, blue right patch.
  // Delays are 100/200/300ms; FFmpeg 7 reports a 1/100000 stream clock.
  const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAYAAAB/qH1jAAAACGFjVEwAAAADAAAAAbnqilYAAAAaZmNUTAAAAAAAAAAEAAAAAgAAAAAAAAAAAAEACgAAdYjXEwAAABJJREFUeJxj+M/A8B8ZM6ALAAAPIQ/xBDfGnwAAABpmY1RMAAAAAQAAAAIAAAACAAAAAAAAAAAAAQAFAAB4e3HpAAAAEmZkQVQAAAACeJxjYPgPhTAGAEPOB/neaCfZAAAAGmZjVEwAAAADAAAAAgAAAAIAAAACAAAAAAADAAoAALwdD5wAAAAUZmRBVAAAAAR4nGNgYPj/H4KhDAA/0gf5cTR2RQAAAABJRU5ErkJggg==", "base64");
  const expected = [
    { pts: 0, pts_time: "0.000000", duration: 10000, duration_time: "0.100000" },
    { pts: 10000, pts_time: "0.100000", duration: 20000, duration_time: "0.200000" },
    { pts: 30000, pts_time: "0.300000", duration: 30000, duration_time: "0.300000" }
  ];
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in.apng", input);
    for (const fields of [undefined, "pts,pts_time,duration,duration_time,pkt_duration,pkt_duration_time", "duration,duration_time"]) {
      const selection = fields === undefined ? "-show_frames -show_streams -count_frames" : `-show_entries frame=${fields}`;
      const result = await shell.exec(`ffprobe -v error ${selection} -of json /in.apng`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const report = JSON.parse(result.stdout);
      assert.equal(report.frames.length, 3);
      for (const [index, frame] of report.frames.entries()) {
        assert.equal(Object.hasOwn(frame, "pkt_duration"), false);
        assert.equal(Object.hasOwn(frame, "pkt_duration_time"), false);
        if (fields === undefined) {
          for (const [key, value] of Object.entries(expected[index]!)) assert.equal(frame[key], value);
          assert.equal(frame.width, 4);
          assert.equal(frame.height, 2);
        }
      }
      if (fields === undefined) {
        assert.equal(report.streams.length, 1);
        assert.equal(report.streams[0].time_base, "1/100000");
        assert.equal(report.streams[0].nb_read_frames, "3");
      } else {
        assert.deepEqual(report.frames, fields === "duration,duration_time"
          ? expected.map(({ duration, duration_time }) => ({ duration, duration_time })) : expected);
      }
    }
    const decoded = await shell.exec("ffmpeg -v error -i /in.apng -fps_mode passthrough -pix_fmt rgba -f rawvideo /out.raw");
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.equal(decoded.stderr, "");
    const red = [255, 0, 0, 255], green = [0, 255, 0, 255], blue = [0, 0, 255, 255];
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), Buffer.from([
      ...Array(8).fill(red).flat(),
      ...[green, green, red, red, green, green, red, red].flat(),
      ...[green, green, blue, blue, green, green, blue, blue].flat()
    ]));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
