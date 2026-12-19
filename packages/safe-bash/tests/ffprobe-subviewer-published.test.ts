import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

const subviewer = "[INFORMATION]\n[TITLE]Fixture\n[END INFORMATION]\n[SUBTITLE]\n"
  + "00:00:01.24,00:00:02.80\nFirst line[br]continuation\n\n"
  + "00:00:03.40,00:00:05.00\nLast & final\n";

test("bundled ffprobe preserves SubViewer codec identity through file and chunked stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const bom of ["", "\uFEFF"]) {
      const bytes = new TextEncoder().encode(bom + subviewer);
      await writeFuseFile(fs, "/input", bytes);
      for (const input of ["/input", "pipe:0"]) {
        for (const forced of [false, true]) {
          let stdout = "", stderr = "";
          const result = await createFfprobeCommand().execute({
            command: "ffprobe", args: ["-v", "error", ...(forced ? ["-f", "subviewer"] : []),
              "-show_entries", "stream=codec_name,codec_type,time_base:format=format_name:packet=pts,duration",
              "-show_packets", "-of", "json", input],
            fs, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {
              for (let offset = 0; offset < bytes.length; offset += 3) yield bytes.subarray(offset, offset + 3);
            } },
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
          });
          const label = `${input}, forced=${forced}, BOM=${bom.length > 0}`;
          assert.equal(result.exitCode, 0, `${label}: ${stderr}`);
          assert.equal(stderr, "", label);
          const probe = JSON.parse(stdout);
          // FFmpeg's SubViewer demuxer uses AV_CODEC_ID_SUBVIEWER and a millisecond time base.
          assert.deepEqual(probe.streams, [{ codec_name: "subviewer", codec_type: "subtitle", time_base: "1/1000" }], label);
          assert.deepEqual(probe.format, { format_name: "subviewer" }, label);
          assert.deepEqual(probe.packets.map((packet: { pts: number; duration: number }) => [packet.pts, packet.duration]),
            [[1240, 1560], [3400, 1600]], label);
        }
      }
    }
    let stderr = "";
    const converted = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-i", "/input", "/out.vtt"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write() {} },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(converted.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.vtt")),
      "WEBVTT\n\n00:01.240 --> 00:02.800\nFirst line\ncontinuation\n\n00:03.400 --> 00:05.000\nLast & final\n");
  } finally {
    await fs.destroy();
  }
});
