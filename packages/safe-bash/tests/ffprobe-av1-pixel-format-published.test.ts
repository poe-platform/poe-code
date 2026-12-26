import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

// Recorded libaom AV1 clips; decoded formats independently verified with PyAV 19.1.0.
// The four 64x48 clips retain the original three-frame reproductions. Additional
// 16x16 clips use FFmpeg n9.0.2: -f lavfi -i testsrc2=size=16x16:rate=1:duration=1
// -vf format=PIX_FMT -c:v libaom-av1 -cpu-used 8 -threads 1 -crf 0 -b:v 0.
// av1C headers agree with the recorded depth, monochrome and chroma formats.
test("bundled ffprobe preserves AV1 chroma, bit depth and monochrome profiles", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createFfprobeCommand();
  try {
    for (const [pixFmt, profile] of [
      ["yuv420p", "Main"],
      ["yuv420p10le", "Main"],
      ["yuv420p12le", "Professional"],
      ["yuv422p", "Professional"],
      ["yuv422p10le", "Professional"],
      ["yuv422p12le", "Professional"],
      ["yuv444p", "High"],
      ["yuv444p10le", "High"],
      ["yuv444p12le", "Professional"],
      ["gray", "Main"],
      ["gray10le", "Main"],
      ["gray12le", "Professional"]
    ] as const) {
      const bytes = readFileSync(new URL(`./fixtures/av1-pixel-format/av1-${pixFmt}.mp4`, import.meta.url));
      await writeFuseFile(fs, "/input.mp4", bytes);
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: "ffprobe", args: ["-v", "error", "-show_streams", "-of", "json", "/input.mp4"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, `${pixFmt}: ${stderr}`);
      // dav1d caps 32-bit decoding to 8192² pixels; FFmpeg logs that notice at error level.
      assert.match(stderr, /^(?:\[libdav1d @ 0x[0-9a-f]+\] Frame size limit reduced from 2147483647 to 67108864\.\n){2}$/u, pixFmt);
      const { streams } = JSON.parse(stdout);
      assert.equal(streams.length, 1, pixFmt);
      assert.equal(streams[0].codec_name, "av1", pixFmt);
      assert.equal(streams[0].pix_fmt, pixFmt, pixFmt);
      assert.equal(streams[0].profile, profile, pixFmt);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.mp4")), bytes, pixFmt);
    }
  } finally {
    await fs.destroy();
  }
});
