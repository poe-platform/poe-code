import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfprobeCommand } from "../../src/commands/ffprobe/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

// FFmpeg's SubViewer v1 demuxer identifies AV_CODEC_ID_SUBVIEWER1.
test("bundled ffprobe identifies SubViewer v1 and preserves packet seconds for files and chunked stdin", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const bytes = new TextEncoder().encode([
    "******** START SCRIPT ********", "[00:00:01]", "First",
    "[00:00:03]", "Second", "[00:00:05]", ""
  ].join("\n"));
  await writeFuseFile(fs, "/input.sub", bytes);
  for (const input of ["/input.sub", "pipe:0"]) {
    for (const format of [[], ["-f", "subviewer1"]]) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", ...format, "-show_packets", "-show_entries",
          "stream=codec_name,codec_type,time_base:format=format_name:packet=pts,dts,duration,pts_time,duration_time", "-of", "json", input],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          assert.equal(input, "pipe:0", "file input must not consume stdin");
          for (let offset = 0; offset < bytes.length; offset += 5) yield bytes.subarray(offset, offset + 5);
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), {
        programs: [], stream_groups: [],
        packets: [
          { pts: 1, dts: 1, duration: 2, pts_time: "1.000000", duration_time: "2.000000" },
          { pts: 3, dts: 3, duration: 2, pts_time: "3.000000", duration_time: "2.000000" }
        ],
        streams: [{ codec_name: "subviewer1", codec_type: "subtitle", time_base: "1/1" }],
        format: { format_name: "subviewer1" }
      });
    }
  }
});
