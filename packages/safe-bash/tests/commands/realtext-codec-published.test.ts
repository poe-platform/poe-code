import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfprobeCommand } from "../../src/commands/ffprobe/index.js";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

const input = new TextEncoder().encode(
  '<window><time begin="1" end="2"/><clear/>First<br/>line' +
  '<time begin="3" end="4"/><clear/>Second</window>'
);

test("bundled ffprobe preserves RealText codec identity for detected and forced file/stdin inputs", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.rt", input);
  for (const target of ["/input.rt", "pipe:0"]) {
    for (const format of [[], ["-f", "realtext"]]) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({ command: "ffprobe",
        args: ["-v", "error", ...format, "-show_entries",
          "stream=codec_name,codec_type:format=format_name", "-of", "json", target],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          assert.equal(target, "pipe:0");
          for (let offset = 0; offset < input.length; offset += 5) yield input.subarray(offset, offset + 5);
        } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), {
        programs: [], stream_groups: [],
        streams: [{ codec_name: "realtext", codec_type: "subtitle" }],
        format: { format_name: "realtext" }
      });
    }
  }
});

test("bundled ffmpeg still converts RealText dialogue and timing to SRT", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.rt", input);
  let stdout = "", stderr = "";
  const result = await createFfmpegCommand().execute({ command: "ffmpeg",
    args: ["-v", "error", "-i", "/input.rt", "-f", "srt", "pipe:1"],
    fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.equal(stdout, "1\n00:00:01,000 --> 00:00:02,000\nFirst\nline\n\n" +
    "2\n00:00:03,000 --> 00:00:04,000\nSecond\n\n");
});
