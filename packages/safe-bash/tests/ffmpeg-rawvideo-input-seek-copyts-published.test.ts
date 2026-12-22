import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 output for two 8x8 YUV420P frames at 2 fps.
for (const [flags, pts] of [
  [[], 0],
  [["-copyts"], 1],
  [["-copyts", "-start_at_zero"], 1]
] as const) {
  test(`bundled ffmpeg retains rawvideo seek timestamps with ${flags.join(" ") || "default timing"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const input = Buffer.from(Array.from({ length: 192 }, (_, i) => i));
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-y", "-ss", "0.5", ...flags, "-f", "rawvideo", "-video_size", "8x8",
          "-pixel_format", "yuv420p", "-framerate", "2", "-i", "/in", "-bitexact", "-f", "framecrc", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")),
        "#tb 0: 1/2\n#media_type 0: video\n#codec_id 0: rawvideo\n#dimensions 0: 8x8\n#sar 0: 0/1\n" +
        `0,          ${pts},          ${pts},        1,       96, 0x127735d0\n`);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally { await fs.destroy(); }
  });
}
