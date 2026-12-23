import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";

test("bundled ffprobe separates H.264 packet durations from the fragment timeline", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
  try {
    // Native FFmpeg 7.0.2: eight frames at 7 fps, four fragments, 700 Hz clock.
    await writeFuseFile(fs, "/in.mp4", readFileSync(new URL("./fixtures/ffprobe-h264-fragmented.mp4", import.meta.url)));
    const result = await shell.exec("ffprobe -v error -show_entries packet=pts,dts,duration,duration_time:stream=time_base,start_time,duration -of json /in.mp4");
    assert.equal(result.exitCode, 0, result.stderr);
    const probe = JSON.parse(result.stdout);
    assert.deepEqual(probe.packets, Array.from({ length: 8 }, (_, i) => ({
      pts: i * 100, dts: i * 100, duration: 1, duration_time: "0.001429"
    })));
    assert.deepEqual(probe.streams, [{ time_base: "1/700", start_time: "0.000000", duration: "1.142857" }]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
