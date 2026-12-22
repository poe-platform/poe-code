import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recording from "../../safe-bash-command-ffmpeg/src/fixtures/fpsmax.json" with { type: "json" };

for (const { option, rate, indices } of recording.cases) {
  test(`bundled ffmpeg matches recorded ${option} ${rate} frames`, async () => {
    const fs = createMemoryFuseFileSystem();
    const pixels = Buffer.from(recording.inputBase64, "base64");
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", pixels);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "16x16", "-framerate", "5", "-i", "/in", option, rate,
          "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")),
        Buffer.concat(indices.map(index => pixels.subarray(index * 256, (index + 1) * 256))));
      assert.equal(reserved, 0);
    } finally {
      await fs.destroy();
    }
  });
}
