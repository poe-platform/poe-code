import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFmpeg fixtures; avidec.c retains BITMAPINFOHEADER.biCompression.
test("bundled ffprobe preserves AVI compression tags from files and chunked stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createFfprobeCommand();
  try {
    for (const [fixture, codec, tag, hex, width, height, duration] of [
      ["vp9.avi", "vp9", "VP90", "0x30395056", 96, 64, "3.000000"],
      ["bgr24.avi", "rawvideo", "[0][0][0][0]", "0x0000", 3, 2, "0.800000"],
      ["packet-positions-faststart.mp4", "h264", "avc1", "0x31637661", 32, 24, "1.000000"]
    ] as const) {
      const bytes = readFileSync(new URL(`../../mp4-ast/src/fixtures/${fixture}`, import.meta.url));
      await writeFuseFile(fs, `/${fixture}`, bytes);
      for (const input of [`/${fixture}`, "-"]) {
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: "ffprobe", args: ["-v", "error", "-select_streams", "v", "-of", "json",
            "-show_entries", "stream=codec_name,codec_tag_string,codec_tag,width,height:format=format_name,duration", input],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: { async *[Symbol.asyncIterator]() {
            if (input === "-") for (let offset = 0; offset < bytes.length; offset += 127) yield bytes.subarray(offset, offset + 127);
          } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, `${fixture} ${input}: ${stderr}`);
        assert.equal(stderr, "");
        const report = JSON.parse(stdout);
        assert.deepEqual(report.streams, [{ codec_name: codec, codec_tag_string: tag, codec_tag: hex, width, height }]);
        assert.equal(report.format.format_name, fixture.endsWith(".avi") ? "avi" : "mov,mp4,m4a,3gp,3g2,mj2");
        assert.equal(report.format.duration, duration);
      }
    }
  } finally {
    await fs.destroy();
  }
});
