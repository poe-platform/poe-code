import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const sami = new TextEncoder().encode("<SAMI><BODY><SYNC Start=1000><P>First<SYNC Start=3000><P>Second</BODY></SAMI>");

for (const input of ["/input", "pipe:0"]) {
  for (const format of [[], ["-f", "sami"]]) {
    test(`bundled ffprobe reports the SAMI codec via ${input} (${format.length ? "explicit" : "automatic"})`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/input", sami);
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({ command: "ffprobe",
        args: ["-v", "error", ...format, "-show_packets", "-show_entries",
          "stream=codec_name,codec_type,time_base:format=format_name:packet=pts", "-of", "json", input],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          assert.equal(input, "pipe:0");
          for (let offset = 0; offset < sami.length; offset += 5) yield sami.subarray(offset, offset + 5);
        } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const report = JSON.parse(stdout);
      assert.deepEqual(report.streams, [{ codec_name: "sami", codec_type: "subtitle", time_base: "1/1000" }]);
      assert.deepEqual(report.format, { format_name: "sami" });
      assert.deepEqual(report.packets, [{ pts: 1000 }, { pts: 3000 }]);
    });
  }
}

test("bundled ffmpeg preserves decoded SAMI text and timing in SRT output", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.smi", sami);
  let stdout = "", stderr = "";
  const result = await createFfmpegCommand().execute({ command: "ffmpeg",
    args: ["-v", "error", "-i", "/input.smi", "-f", "srt", "pipe:1"],
    fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.equal(stdout, "1\n00:00:01,000 --> 00:00:03,000\nFirst\n\n2\n00:00:03,000 --> 1193:02:50,295\nSecond\n\n");
});
