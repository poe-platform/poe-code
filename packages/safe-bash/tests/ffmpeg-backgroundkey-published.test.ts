import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg keys YUVA against a fixed first frame", async () => {
  const width = 8, height = 6, size = width * height, count = 4;
  const input = Uint8Array.from({ length: size * 4 * count }, (_, offset) => {
    const pixel = offset % size;
    return (13 * (pixel % width) + 29 * Math.floor(pixel / width) +
      37 * Math.floor(offset / (size * 4)) + 53 * (Math.floor(offset / size) % 4)) % 256;
  });
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuva444p",
        "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf",
        "backgroundkey=threshold=1:similarity=0.125:blend=0", "-fps_mode", "passthrough",
        "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, input.length);
    // Recorded FFmpeg 7.0.2 output, independently verified with integer YUV distances.
    assert.equal(createHash("sha256").update(output).digest("hex"),
      "4da1ec14457e4ec73113afde1c8ff22d1f02d962c1e1ee85307afc64b84949af");
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    assert.equal(reserved, 0);
  } finally {
    await fs.destroy();
  }
});
