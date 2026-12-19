import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfprobeCommand } from "../../src/commands/ffprobe/index.js";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

// SubViewer v1 packets retain the NUL that replaces the input newline.
// Decoding those packets must not leak the terminator into subtitle exports.
test("bundled ffprobe identifies SubViewer v1 and preserves packet seconds and lengths without leaking terminators", async t => {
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
          "stream=codec_name,codec_type,time_base:format=format_name:packet=pts,dts,duration,pts_time,duration_time,size", "-of", "json", input],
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
          { pts: 1, dts: 1, duration: 2, pts_time: "1.000000", duration_time: "2.000000", size: "6" },
          { pts: 3, dts: 3, duration: 2, pts_time: "3.000000", duration_time: "2.000000", size: "7" }
        ],
        streams: [{ codec_name: "subviewer1", codec_type: "subtitle", time_base: "1/1" }],
        format: { format_name: "subviewer1" }
      });
    }
  }
  for (const [extension, expected] of [
    ["srt", "1\n00:00:01,000 --> 00:00:03,000\nFirst\n\n2\n00:00:03,000 --> 00:00:05,000\nSecond\n\n"],
    ["vtt", "WEBVTT\n\n00:01.000 --> 00:03.000\nFirst\n\n00:03.000 --> 00:05.000\nSecond\n"]
  ]) {
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-i", "/input.sub", `/out.${extension}`],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write() {} },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/out.${extension}`)), expected);
  }
});
