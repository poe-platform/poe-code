import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 5.1.4 expectations; newer versions also emit stream_groups.
// The edit list skips 1024 AAC priming samples at a 48000 Hz time base.
const input = readFileSync(new URL("./fixtures/aac-packet-timing/aac-copy.m4a", import.meta.url));

for (const explicit of [false, true]) for (const ignore of [undefined, "0", "1"]) {
  for (const section of ["stream", "packet"]) {
    test(`bundled ffprobe ignore_editlist=${ignore ?? "default"}, explicit=${explicit}, ${section}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in.mp4", input);
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({ limits: {
          maxInputBytes: input.length, maxOutputBytes: 8192, timeoutMs: 1000
        } }).execute({
          command: "ffprobe", args: ["-v", "error", ...(explicit ? ["-f", "mov"] : []),
            ...(ignore === undefined ? [] : ["-ignore_editlist", ignore]),
            ...(section === "packet" ? ["-read_intervals", "%+#2"] : []),
            "-show_entries", section === "packet" ? "packet=pts,dts,duration" : "stream=index,codec_name,time_base",
            "-of", "json", "/in.mp4"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.deepEqual(JSON.parse(stdout), section === "stream" ? {
          programs: [], stream_groups: [], streams: [{ index: 0, codec_name: "aac", time_base: "1/48000" }]
        } : { packets: ignore === "1" ? [
          { pts: 0, dts: 0, duration: 1024 },
          { pts: 1024, dts: 1024, duration: 1024 }
        ] : [
          { pts: -1024, dts: -1024, duration: 1024, side_data_list: [{}] },
          { pts: 0, dts: 0, duration: 1024 }
        ] });
      } finally { await fs.destroy(); }
    });
  }
}
