import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFprobe 7.0.2 recorded ticks for three BGR24 pictures at 5 and 6 fps.
for (const [fixture, rate, times] of [
  [0, 5, ["0.000000", "0.200000", "0.400000"]],
  [1, 6, ["0.000000", "0.166667", "0.333333"]]
] as const) for (const stdin of [false, true]) {
  it(`bundled ffprobe uses the AVI video clock at ${rate} fps, stdin=${stdin}`, async () => {
    const bytes = gunzipSync(readFileSync(new URL(`../../mp4-ast/src/fixtures/bgr-clock-${fixture}.avi.gz`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    try {
      if (!stdin) await writeFuseFile(fs, "/in.avi", bytes);
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-show_entries",
          "stream=time_base:packet=pts,dts,duration,pts_time,dts_time,duration_time:frame=pts,duration,pts_time,duration_time",
          "-of", "json", stdin ? "pipe:0" : "/in.avi"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() { if (stdin) yield bytes; } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), {
        programs: [], stream_groups: [], streams: [{ time_base: `1/${rate}` }],
        packets_and_frames: times.flatMap((time, tick) => [
          { type: "packet", pts: tick, dts: tick, duration: 1, pts_time: time, dts_time: time, duration_time: times[1] },
          { type: "frame", pts: tick, duration: 1, pts_time: time, duration_time: times[1] }
        ])
      });
    } finally {
      await fs.destroy();
    }
  });
}
