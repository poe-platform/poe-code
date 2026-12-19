import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Pixel formats independently recorded with native FFprobe/PyAV 18.1.1.
// The hvcC chroma and depth fields agree with the decoded formats.
test("bundled ffprobe preserves HEVC chroma and bit depth", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createFfprobeCommand();
  try {
    for (const [file, pixFmt] of [
      ["hevc-profile/hevc-main8.mp4", "yuv420p"],
      ["hevc-profile/hevc-main10.mp4", "yuv420p10le"],
      ["hevc-pixel-format/hevc-yuv422p10le.mp4", "yuv422p10le"],
      ["hevc-pixel-format/hevc-yuv444p12le.mp4", "yuv444p12le"],
      ["hevc-pixel-format/hevc-yuv444p.mp4", "yuv444p"],
      ["hevc-pixel-format/hevc-yuv420p12le.mp4", "yuv420p12le"]
    ] as const) {
      const bytes = readFileSync(new URL(`./fixtures/${file}`, import.meta.url));
      await writeFuseFile(fs, "/input.mp4", bytes);
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: "ffprobe", args: ["-v", "error", "-show_streams", "-of", "json", "/input.mp4"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, `${file}: ${stderr}`);
      assert.equal(stderr, "", file);
      const { streams } = JSON.parse(stdout);
      assert.equal(streams.length, 1, file);
      assert.equal(streams[0].codec_name, "hevc", file);
      assert.equal(streams[0].pix_fmt, pixFmt, file);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.mp4")), bytes, file);
    }
  } finally {
    await fs.destroy();
  }
});
