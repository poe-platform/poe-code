import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFmpeg fixtures: packed rawvideo has no macroblock padding.
for (const [filename, codec, pixFmt, width, height, format] of [
  ["bgr24.avi", "rawvideo", "bgr24", 3, 2, "avi"],
  ["rgb.nut", "rawvideo", "rgb24", 3, 2, "nut"],
  ["bgr.nut", "rawvideo", "bgr24", 3, 2, "nut"],
  ["packet-positions-faststart.mp4", "h264", "yuv420p", 32, 24, "mov,mp4,m4a,3gp,3g2,mj2"]
] as const) for (const stdin of [false, true]) {
  test(`bundled ffprobe preserves coded dimensions: ${filename}, stdin=${stdin}`, async () => {
    const bytes = readFileSync(new URL(`../../mp4-ast/src/fixtures/${filename}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    try {
      if (!stdin) await writeFuseFile(fs, `/${filename}`, bytes);
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-select_streams", "v", "-show_entries",
          "stream=codec_name,codec_type,pix_fmt,width,height,coded_width,coded_height:format=format_name",
          "-of", "json", stdin ? "pipe:0" : `/${filename}`],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          if (stdin) for (let offset = 0; offset < bytes.length; offset += 127)
            yield bytes.subarray(offset, offset + 127);
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const probe = JSON.parse(stdout);
      assert.deepEqual(probe.streams, [{ codec_name: codec, codec_type: "video", pix_fmt: pixFmt,
        width, height, coded_width: width, coded_height: height }]);
      assert.deepEqual(probe.format, { format_name: format });
    } finally {
      await fs.destroy();
    }
  });
}
