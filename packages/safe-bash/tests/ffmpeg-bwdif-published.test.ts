import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 output for eight moving-rectangle grayscale frames.
test("bundled ffmpeg bwdif preserves all eight frames and matches every recorded byte", async () => {
  const width = 64, height = 48, frames = 8;
  const input = new Uint8Array(width * height * frames);
  for (let n = 0; n < frames; n++) {
    for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
  }
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", "bwdif=mode=send_frame:parity=tff",
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, input.length);
    assert.equal(createHash("sha256").update(output).digest("hex"), "906dedd232faac107d4309388f96dc312bfeff0a75fc2ba02610a182e5564802");
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    assert.equal(reserved, 0);
  } finally { await fs.destroy(); }
});
