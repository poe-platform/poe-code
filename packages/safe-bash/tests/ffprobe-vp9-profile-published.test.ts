import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFmpeg 7.0.2 libvpx-vp9 outputs; provenance in mp4-ast's dash-vp9-codecs.test.ts.
test("bundled ffprobe reports VP9 profile and high-depth pixel formats from files and chunked stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createFfprobeCommand();
  try {
    for (const [fixture, profile, pixFmt, width, height] of [
      ["dash-vp9-profile2-10.webm", "Profile 2", "yuv420p10le", 32, 24],
      ["dash-vp9-profile3-12.webm", "Profile 3", "yuv444p12le", 32, 24],
      ["dash-vp9-codec.webm", "Profile 0", "yuv420p", 64, 48]
    ] as const) {
      const bytes = readFileSync(new URL(`../../mp4-ast/src/fixtures/${fixture}`, import.meta.url));
      await writeFuseFile(fs, "/input.webm", bytes);
      for (const input of ["/input.webm", "-"]) {
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: "ffprobe", args: ["-v", "error", "-select_streams", "v", "-show_entries",
            "stream=codec_name,profile,pix_fmt,width,height:format=format_name,duration", "-of", "json", input],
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
        assert.deepEqual(report.streams, [{ codec_name: "vp9", profile, pix_fmt: pixFmt, width, height }]);
        assert.equal(report.format.format_name, "matroska,webm");
        assert.equal(report.format.duration, fixture === "dash-vp9-codec.webm" ? "2.000000" : "0.200000");
      }
    }
  } finally {
    await fs.destroy();
  }
});
