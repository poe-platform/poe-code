import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded native libvpx-vp9 output with BT.2020/PQ broadcast Colour tags.
test("bundled ffprobe reports WebM HDR colour from files and chunked stdin", async () => {
  const bytes = readFileSync(new URL("../../mp4-ast/src/fixtures/vp9-hdr.webm", import.meta.url));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.webm", bytes);
    for (const input of ["/input.webm", "-"]) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-select_streams", "v", "-show_entries",
          "stream=codec_name,width,height,color_transfer,color_space,color_primaries,color_range:format=format_name,duration",
          "-of", "json", input], fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: { async *[Symbol.asyncIterator]() {
          if (input === "-") for (let offset = 0; offset < bytes.length; offset += 127) yield bytes.subarray(offset, offset + 127);
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const report = JSON.parse(stdout);
      assert.equal(report.streams.length, 1);
      const { codec_name, width, height, color_transfer, color_space, color_primaries, color_range } = report.streams[0];
      assert.deepEqual({ codec_name, width, height, color_transfer, color_space, color_primaries, color_range }, {
        codec_name: "vp9", width: 32, height: 24, color_transfer: "smpte2084",
        color_space: "bt2020nc", color_primaries: "bt2020", color_range: "tv"
      });
      assert.equal(report.format.format_name, "matroska,webm");
      assert.equal(report.format.duration, "1.000000");
    }
  } finally {
    await fs.destroy();
  }
});
