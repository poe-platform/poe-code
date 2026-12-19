import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/portable.js";

test("bundled ffprobe counts visible MP4 frames while retaining preroll packets", async () => {
  // Recorded native ffprobe: a 0.2s stream-copy trim of ten 32x24 color frames
  // keeps five encoded packets but displays only three frames at 0, .1 and .2s.
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
  try {
    await writeFuseFile(fs, "/trim.mp4", readFileSync(new URL("./fixtures/media/h264-preroll.mp4", import.meta.url)));
    for (const rows of ["", ":frame=pts_time", ":frame=pts_time:packet=pts_time"]) {
      const result = await shell.exec("ffprobe -v error -count_packets -count_frames -show_entries " +
        "stream=nb_frames,nb_read_packets,nb_read_frames" + rows + " -of json /trim.mp4");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const report = JSON.parse(result.stdout);
      assert.deepEqual(report.streams, [{ nb_frames: "5", nb_read_packets: "5", nb_read_frames: "3" }]);
      const times = ["0.000000", "0.100000", "0.200000"];
      if (rows === ":frame=pts_time") assert.deepEqual(report.frames, times.map(pts_time => ({ pts_time })));
      if (rows.includes(":packet")) {
        assert.deepEqual(report.packets_and_frames.filter((row: { type: string }) => row.type === "frame"),
          times.map(pts_time => ({ type: "frame", pts_time })));
        assert.deepEqual(report.packets_and_frames.filter((row: { type: string }) => row.type === "packet"),
          ["-0.200000", "-0.100000", ...times].map(pts_time => ({ type: "packet", pts_time })));
      }
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
