import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixtures from "./fixtures/nut-packet-duration.json" with { type: "json" };

test("bundled ffprobe omits unknown NUT packet durations and retains constant-rate durations", async () => {
  // Recorded FFmpeg 7.0.2: three RGB24 4x2 frames, byte i = (31*i+17)%256,
  // at 4 fps. Variable timing uses setpts=N*N with passthrough output.
  // Native FFprobe omits variable durations and reports 16384 ticks for CFR.
  const fs = createMemoryFuseFileSystem();
  try {
    for (const fixture of fixtures) {
      const bytes = Buffer.from(fixture.inputHex, "hex");
      await writeFuseFile(fs, "/clip.nut", bytes);
      for (const input of ["/clip.nut", "pipe:0"]) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", args: ["-v", "error", "-show_entries",
            "stream=time_base:packet=pts,pts_time,dts,duration,duration_time,size", "-of", "json", input],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const probe = JSON.parse(stdout);
        assert.deepEqual(probe.streams, [{ time_base: "1/65536" }]);
        assert.deepEqual(probe.packets, fixture.pts.map(pts => ({
          pts, pts_time: (pts / 65536).toFixed(6), dts: pts, size: "24",
          ...(fixture.duration === null ? {} : { duration: fixture.duration, duration_time: "0.250000" })
        })), fixture.name + " " + input);
      }
    }
  } finally {
    await fs.destroy();
  }
});
