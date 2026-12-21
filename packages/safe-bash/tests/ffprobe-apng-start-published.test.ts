import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixtures from "../../mp4-ast/src/fixtures/apng-frame-count.json" with { type: "json" };

// Recorded FFprobe 7.0.2 leaves summary starts unknown while packets start at zero.
for (const { frames, inputHex } of fixtures) {
  test(`bundled ffprobe preserves APNG packet timestamps without summary starts for ${frames} frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/clip.png", Buffer.from(inputHex, "hex"));
    for (const demuxer of [[], ["-f", "apng"]]) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", ...demuxer, "-count_packets", "-show_entries",
          "stream=start_pts,start_time:format=start_time:packet=pts,pts_time", "-of", "json", "/clip.png"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), { programs: [], stream_groups: [], streams: [{}], format: {},
        packets: Array.from({ length: frames }, (_, index) => ({ pts: index * 4000, pts_time: (index / 25).toFixed(6) })) });
    }
  });
}
