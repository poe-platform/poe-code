import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 software Lavapipe chart: two 16x16 RGBA frames.
const input = Uint8Array.from({ length: 2048 }, (_, i) =>
  (17 * (Math.floor(i / 4) % 16) + 9 * (Math.floor(i / 64) % 16) +
    57 * (i % 4) + 13 * Math.floor(i / 1024)) % 256);

for (const method of ["vulkan", "none"]) {
  it(`bundled FFmpeg supplies the upload device for ${method}`, async () => {
    const fs = createMemoryFuseFileSystem(), keep = new TextEncoder().encode("KEEP");
    try {
      await writeFuseFile(fs, "/in.raw", input);
      await writeFuseFile(fs, "/out.raw", keep);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-y", "-v", "warning", "-hwaccel", method,
          "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "16x16", "-framerate", "4",
          "-i", "/in.raw", "-vf", "hwupload,hwdownload,format=rgba",
          "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out.raw"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, method === "vulkan" ? 0 : 234, stderr);
      assert.deepEqual(await readFuseFile(fs, "/out.raw"), method === "vulkan" ? input : keep);
      assert.deepEqual(await readFuseFile(fs, "/in.raw"), input);
    } finally { await fs.destroy(); }
  });
}
